//! Pod shells: an interactive exec with a terminal, whose output goes to a callback as it arrives.
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use k8s_openapi::api::core::v1::Pod;
use k8s_openapi::apimachinery::pkg::apis::meta::v1::Status;
use kube::api::{Api, AttachParams, Request, TerminalSize};
use kube::client::Connection;
use kube::{Client, Resource};
use tokio::sync::{mpsc, watch};

use crate::ConnectError;

/// bash when the image has it, else sh, like k9s; an image without sh cannot open a shell. It first prints its process
/// id in an OSC sequence, which terminals ignore, so a closed session can hang it up.
const SHELL: [&str; 3] = [
    "/bin/sh",
    "-c",
    r"printf '\033]7770;%s\007' $$; command -v bash >/dev/null && exec bash || exec sh",
];
const PID_MARK: &[u8] = b"\x1b]7770;";
/// The bytes of output the terminal may have left to draw before the shell waits for it.
const OUTPUT_WINDOW: usize = 512 * 1024;
/// The channels of the exec protocol: the first byte of each message.
const STDIN: u8 = 0;
pub(crate) const STDOUT: u8 = 1;
pub(crate) const STATUS: u8 = 3;
const RESIZE: u8 = 4;
/// Keeps an idle connection open, as kube does for its own exec.
const PING_INTERVAL: Duration = Duration::from_secs(60);
/// How long a dropped session waits for the shell to hang up before it closes the connection anyway.
const HANG_UP_WAIT: Duration = Duration::from_secs(5);

pub enum ShellEvent {
    /// Terminal output; a UTF-8 character may span two chunks.
    Output(Vec<u8>),
    /// The session ended: the shell exited, or the connection dropped. `message` says why when it was not a clean exit.
    Ended { message: Option<String> },
}

enum Input {
    Keys(Vec<u8>),
    Resize(TerminalSize),
}

/// One shell. Dropping it hangs up the shell in the container, then closes the connection.
pub struct ShellSession {
    input: mpsc::UnboundedSender<Input>,
    /// The bytes of output the terminal drew since the session opened.
    drawn: watch::Sender<usize>,
    /// The session tasks still running: 1 while the connection is open.
    pub live: Arc<AtomicUsize>,
}

impl ShellSession {
    /// Opens a shell in `container` (the only one when None) of `pod`, sized `columns` x `rows`. Call it inside the
    /// Tokio runtime. The output waits while the terminal has much left to draw, so tell `drawn` what it drew.
    pub async fn open(
        client: &Client,
        namespace: &str,
        pod: &str,
        container: Option<&str>,
        (columns, rows): (u16, u16),
        mut on_event: impl FnMut(ShellEvent) + Send + 'static,
    ) -> Result<Self, ConnectError> {
        let mut params = AttachParams::interactive_tty();
        if let Some(container) = container {
            params = params.container(container);
        }
        let pods = Api::<Pod>::namespaced(client.clone(), namespace);
        let connection = exec(client, namespace, pod, SHELL, &params).await?;
        let (mut sink, mut messages) = connection.into_stream().split();
        let (input, mut inputs) = mpsc::unbounded_channel();
        input
            .send(Input::Resize(TerminalSize {
                width: columns,
                height: rows,
            }))
            .expect("the receiver is alive");
        let (drawn, mut drawings) = watch::channel(0);
        let live = Arc::new(AtomicUsize::new(1));
        let running = Running(live.clone());
        let (pod, container) = (pod.to_owned(), container.map(str::to_owned));
        tokio::spawn(async move {
            let _running = running;
            // Output is sent as it arrives, not in 100 ms batches like the other streams: the echo of a key must not
            // wait.
            let mut pid = None;
            let mut status = None;
            let output = async {
                let mut sent = 0;
                while let Some(Ok(message)) = messages.next().await {
                    if !message.is_binary() {
                        continue;
                    }
                    let message = message.into_data();
                    match message.split_first() {
                        Some((&STDOUT, bytes)) if !bytes.is_empty() => {
                            pid = pid.or_else(|| shell_pid(bytes));
                            sent += bytes.len();
                            on_event(ShellEvent::Output(bytes.to_vec()));
                        }
                        Some((&STATUS, json)) if !json.is_empty() => {
                            status = serde_json::from_slice::<Status>(json).ok();
                            return;
                        }
                        _ => {}
                    }
                    // Not reading makes the container wait: its terminal fills up, and the program that writes blocks.
                    let room =
                        drawings.wait_for(|drawn| sent.saturating_sub(*drawn) < OUTPUT_WINDOW);
                    if room.await.is_err() {
                        // The session was dropped: `keys` ends.
                        return std::future::pending().await;
                    }
                }
            };
            // In the same task but apart from the output, so the keys never wait for the output to drain.
            let keys = async {
                let mut ping = tokio::time::interval(PING_INTERVAL);
                ping.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                ping.reset();
                let mut resize = Vec::new();
                loop {
                    let message = tokio::select! {
                        input = inputs.recv() => match input {
                            Some(Input::Keys(keys)) => [&[STDIN], &keys[..]].concat(),
                            Some(Input::Resize(size)) => {
                                let size = serde_json::to_vec(&size).expect("a size is JSON");
                                resize = [&[RESIZE], &size[..]].concat();
                                resize.clone()
                            }
                            None => return,
                        },
                        // The size it already has changes nothing.
                        _ = ping.tick() => resize.clone(),
                    };
                    if sink.send(message.into()).await.is_err() {
                        return std::future::pending().await;
                    }
                }
            };
            let dropped = tokio::select! {
                () = output => false,
                () = keys => true,
            };
            if dropped {
                // The container runtime keeps the shell running when its connection closes, so it is hung up first.
                // shortcut: only the shell gets SIGHUP; a job it started outside its process group goes on running.
                if let Some(pid) = pid {
                    let mut params = AttachParams::default().stderr(false);
                    if let Some(container) = &container {
                        params = params.container(container);
                    }
                    let command = [
                        "/bin/sh".to_owned(),
                        "-c".to_owned(),
                        format!("kill -HUP {pid}"),
                    ];
                    let hang_up = async {
                        if let Ok(process) = pods.exec(&pod, command, &params).await {
                            let _ = process.join().await;
                        }
                    };
                    let _ = tokio::time::timeout(HANG_UP_WAIT, hang_up).await;
                }
                return;
            }
            let message = match status {
                Some(status) if status.status.as_deref() == Some("Success") => None,
                Some(status) => status.message.or(status.reason),
                None => Some("the connection closed".to_owned()),
            };
            on_event(ShellEvent::Ended { message });
        });
        Ok(Self { input, drawn, live })
    }

    /// Sends keys, as the terminal encodes them, to the shell.
    pub fn write(&self, keys: Vec<u8>) {
        // A send fails only after the session ended, which the view already learned.
        let _ = self.input.send(Input::Keys(keys));
    }

    /// Tells that the terminal drew `bytes` more of the output.
    pub fn drawn(&self, bytes: usize) {
        self.drawn.send_modify(|drawn| *drawn += bytes);
    }

    pub fn resize(&self, columns: u16, rows: u16) {
        let _ = self.input.send(Input::Resize(TerminalSize {
            width: columns,
            height: rows,
        }));
    }
}

/// Runs `command` in a container. Unlike `Api::exec`, which reads the output and sends the input in one loop, it leaves
/// both to the caller: while the output waits for the terminal, Ctrl+C must not.
pub(crate) async fn exec<const N: usize>(
    client: &Client,
    namespace: &str,
    pod: &str,
    command: [&str; N],
    params: &AttachParams,
) -> Result<Connection, ConnectError> {
    let request = Request::new(Pod::url_path(&(), Some(namespace)))
        .exec(pod, command, params)
        .map_err(kube::Error::BuildRequest)?;
    Ok(client.connect(request).await?)
}

/// The process id the shell prints first, see `SHELL`.
fn shell_pid(output: &[u8]) -> Option<u32> {
    let at = output
        .windows(PID_MARK.len())
        .position(|window| window == PID_MARK)?
        + PID_MARK.len();
    let digits = output[at..]
        .iter()
        .take_while(|byte| byte.is_ascii_digit())
        .count();
    std::str::from_utf8(&output[at..at + digits])
        .ok()?
        .parse()
        .ok()
}

/// Counts the session task while it runs.
struct Running(Arc<AtomicUsize>);

impl Drop for Running {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::exec_fake::{self, Exec};

    const PROMPT: &[u8] = b"\x1b]7770;4012\x07bash-5.2# ";

    #[test]
    fn reads_the_process_id_the_shell_prints_first() {
        assert_eq!(shell_pid(PROMPT), Some(4012));
        assert_eq!(shell_pid(b"bash-5.2# "), None);
    }

    /// Chunks of 32 KB that each repeat their own number, so a lost or moved one shows.
    fn burst(chunks: u32) -> Vec<u8> {
        (0..chunks)
            .flat_map(|chunk| chunk.to_be_bytes().repeat(8 * 1024))
            .collect()
    }

    type Printed = Arc<Mutex<Vec<u8>>>;

    async fn open(client: &Client) -> (ShellSession, Printed) {
        let printed = Printed::default();
        let sink = printed.clone();
        let session =
            ShellSession::open(client, "lab", "web", Some("app"), (80, 24), move |event| {
                if let ShellEvent::Output(bytes) = event {
                    sink.lock().unwrap().extend(bytes);
                }
            });
        (session.await.unwrap(), printed)
    }

    /// Waits until what is printed stops growing, and returns its length.
    async fn settled(printed: &Printed) -> usize {
        let mut before = 0;
        loop {
            tokio::time::sleep(Duration::from_millis(200)).await;
            let now = printed.lock().unwrap().len();
            if now > 0 && now == before {
                return now;
            }
            before = now;
        }
    }

    #[tokio::test]
    async fn a_burst_waits_for_the_terminal_and_loses_nothing_while_ctrl_c_still_goes_through() {
        // More than the 50 MB an xterm.js terminal holds before it throws output away.
        let sent = burst(1700);
        let (client, mut execs) = exec_fake::server().await;
        let (session, printed) = open(&client).await;
        let Exec {
            mut input,
            mut output,
            ..
        } = execs.recv().await.unwrap();
        let writer = tokio::spawn({
            let sent = sent.clone();
            async move {
                for chunk in sent.chunks(32 * 1024) {
                    assert!(output.send(STDOUT, chunk).await);
                }
                output.succeed().await;
            }
        });

        let held = settled(&printed).await;
        assert!(held < OUTPUT_WINDOW + 32 * 1024, "{held} bytes unread");
        session.write(vec![3]);
        let ctrl_c = async { while input.next().await.unwrap() != (STDIN, vec![3]) {} };
        tokio::time::timeout(Duration::from_secs(5), ctrl_c)
            .await
            .expect("Ctrl+C reaches the shell while its output waits");

        let mut drawn = 0;
        while session.live.load(Ordering::SeqCst) != 0 {
            let now = printed.lock().unwrap().len();
            session.drawn(now - drawn);
            drawn = now;
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        writer.await.unwrap();
        assert!(*printed.lock().unwrap() == sent, "every byte, in order");
    }

    #[tokio::test]
    async fn closing_a_shell_whose_output_waits_hangs_it_up() {
        let (client, mut execs) = exec_fake::server().await;
        let (session, printed) = open(&client).await;
        let mut shell = execs.recv().await.unwrap();
        tokio::spawn(async move {
            shell.output.send(STDOUT, PROMPT).await;
            while shell.output.send(STDOUT, &[b'x'; 32 * 1024]).await {}
        });
        settled(&printed).await;

        let live = session.live.clone();
        drop(session);
        let mut hang_up = execs.recv().await.unwrap();
        assert!(
            hang_up.uri.contains("command=kill+-HUP+4012") && hang_up.uri.contains("container=app"),
            "{}",
            hang_up.uri
        );
        hang_up.output.succeed().await;
        let stopped = async {
            while live.load(Ordering::SeqCst) != 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(2), stopped)
            .await
            .expect("the session stops at once");
    }
}
