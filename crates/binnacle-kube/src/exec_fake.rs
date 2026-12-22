//! An API server on a local port that upgrades each exec to a WebSocket, for the tests of what runs in a container.
use base64::Engine;
use kube::{Client, Config};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;

/// One exec, as the server sees it.
pub(crate) struct Exec {
    /// Its path and query.
    pub(crate) uri: String,
    pub(crate) input: Input,
    pub(crate) output: Output,
}

pub(crate) struct Input(OwnedReadHalf);
pub(crate) struct Output(OwnedWriteHalf);

impl Input {
    /// The next channel and data the client sends, None once it closed the connection.
    pub(crate) async fn next(&mut self) -> Option<(u8, Vec<u8>)> {
        loop {
            let mut head = [0; 2];
            self.0.read_exact(&mut head).await.ok()?;
            let length = match head[1] & 0x7f {
                126 => self.0.read_u16().await.ok()? as usize,
                127 => self.0.read_u64().await.ok()? as usize,
                length => length as usize,
            };
            let mut mask = [0; 4];
            self.0.read_exact(&mut mask).await.ok()?;
            let mut data = vec![0; length];
            self.0.read_exact(&mut data).await.ok()?;
            for (at, byte) in data.iter_mut().enumerate() {
                *byte ^= mask[at % 4];
            }
            const BINARY: u8 = 2;
            if head[0] & 0x0f == BINARY {
                let channel = data.remove(0);
                return Some((channel, data));
            }
        }
    }
}

impl Output {
    /// Sends `data` on `channel`: 1 is stdout, 2 stderr, 3 the status. False once the client is gone.
    pub(crate) async fn send(&mut self, channel: u8, data: &[u8]) -> bool {
        let mut frame = vec![0x82, 127];
        frame.extend((data.len() as u64 + 1).to_be_bytes());
        frame.push(channel);
        frame.extend(data);
        self.0.write_all(&frame).await.is_ok()
    }

    /// Sends the status of a command that ended well.
    pub(crate) async fn succeed(&mut self) {
        self.send(3, br#"{"metadata":{},"status":"Success"}"#).await;
    }
}

/// A client of the server, and each exec it asks for.
pub(crate) async fn server() -> (Client, mpsc::UnboundedReceiver<Exec>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let client = Client::try_from(Config::new(url.parse().unwrap())).unwrap();
    let (opened, execs) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            if opened.send(upgrade(socket).await).is_err() {
                return;
            }
        }
    });
    (client, execs)
}

async fn upgrade(mut socket: TcpStream) -> Exec {
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        head.push(socket.read_u8().await.unwrap());
    }
    let head = String::from_utf8(head).unwrap();
    let uri = head.split(' ').nth(1).unwrap().to_owned();
    let key = head
        .lines()
        .filter_map(|line| line.split_once(": "))
        .find(|(name, _)| name.eq_ignore_ascii_case("sec-websocket-key"))
        .unwrap()
        .1;
    let digest = sha1(format!("{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11").as_bytes());
    let accept = base64::engine::general_purpose::STANDARD.encode(digest);
    let answer = format!(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: {accept}\r\nSec-WebSocket-Protocol: v5.channel.k8s.io\r\n\r\n"
    );
    socket.write_all(answer.as_bytes()).await.unwrap();
    let (input, output) = socket.into_split();
    Exec {
        uri,
        input: Input(input),
        output: Output(output),
    }
}

/// The WebSocket handshake wants SHA-1, which no direct dependency has.
fn sha1(message: &[u8]) -> [u8; 20] {
    let mut state: [u32; 5] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
    let mut padded = message.to_vec();
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend((message.len() as u64 * 8).to_be_bytes());
    for block in padded.chunks(64) {
        let mut words: Vec<u32> = block
            .chunks(4)
            .map(|word| u32::from_be_bytes(word.try_into().unwrap()))
            .collect();
        for at in 16..80 {
            words.push(
                (words[at - 3] ^ words[at - 8] ^ words[at - 14] ^ words[at - 16]).rotate_left(1),
            );
        }
        let [mut a, mut b, mut c, mut d, mut e] = state;
        for (at, word) in words.iter().enumerate() {
            let (mixed, constant) = match at / 20 {
                0 => ((b & c) | (!b & d), 0x5a827999),
                1 => (b ^ c ^ d, 0x6ed9eba1),
                2 => ((b & c) | (b & d) | (c & d), 0x8f1bbcdc),
                _ => (b ^ c ^ d, 0xca62c1d6),
            };
            let next = a
                .rotate_left(5)
                .wrapping_add(mixed)
                .wrapping_add(e)
                .wrapping_add(constant)
                .wrapping_add(*word);
            (e, d, c, b, a) = (d, c, b.rotate_left(30), a, next);
        }
        for (total, part) in state.iter_mut().zip([a, b, c, d, e]) {
            *total = total.wrapping_add(part);
        }
    }
    let mut digest = [0; 20];
    for (bytes, word) in digest.chunks_mut(4).zip(state) {
        bytes.copy_from_slice(&word.to_be_bytes());
    }
    digest
}
