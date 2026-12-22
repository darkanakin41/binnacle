//! Downloads of one file from a container, through the `tar` of its image. The container is not trusted: what it sends
//! chooses no local path, and only the content of the first regular file is kept.
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures::StreamExt;
use futures::stream::BoxStream;
use k8s_openapi::apimachinery::pkg::apis::meta::v1::Status;
use kube::Client;
use kube::api::AttachParams;
use tar::{EntryType, Header, PaxExtensions};
use tokio::sync::mpsc;

use crate::ConnectError;
use crate::shell::{STATUS, STDOUT, exec};

const STDERR: u8 = 2;
const BLOCK: usize = 512;
/// The most kept of what `tar` says on stderr.
const MAX_STDERR: usize = 4 * 1024;
/// The most of an extended header, such as a long name.
const MAX_EXTENDED: u64 = 1024 * 1024;
/// The most read after the file: the end of an archive is a few empty blocks.
const MAX_TRAILER: usize = 1024 * 1024;
/// The chunks that wait for the disk before the container does.
const WRITES_AHEAD: usize = 16;
const PROGRESS_EVERY: Duration = Duration::from_millis(100);

/// A finished download.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Downloaded {
    pub size: u64,
    /// What `tar` reported although it sent the whole file, such as that the file changed meanwhile.
    pub warning: Option<String>,
}

/// Saves the file at the absolute `path` of `container` as `local`, a link followed in the container. `progress` gets
/// the bytes received and the size. `local` changes only once the file is complete; dropping the future leaves nothing.
pub async fn download(
    client: &Client,
    namespace: &str,
    pod: &str,
    container: &str,
    path: &str,
    local: &Path,
    mut progress: impl FnMut(u64, u64),
) -> Result<Downloaded, ConnectError> {
    check(path)?;
    let params = AttachParams::default().container(container);
    // Arguments, never a shell. An absolute path cannot pass for an option.
    let command = ["tar", "chf", "-", path];
    let connection = exec(client, namespace, pod, command, &params)
        .await
        .map_err(|error| match error {
            ConnectError::Failed { message } => failed(explained(container, message)),
            other => other,
        })?;
    let messages = connection
        .into_stream()
        .take_while(|message| std::future::ready(message.is_ok()))
        .filter_map(|message| {
            let message = message.ok().filter(|message| message.is_binary());
            std::future::ready(message.map(|message| message.into_data().to_vec()))
        });
    let mut answer = Answer {
        messages: messages.boxed(),
        chunk: Vec::new(),
        at: 0,
        stderr: Vec::new(),
        status: None,
    };

    let Some(size) = answer.file_size().await? else {
        return Err(failed(match answer.failure() {
            Some(message) => explained(container, message),
            None => "The connection closed before the file came.".into(),
        }));
    };
    let mut file = Writer::create(local)?;
    let (mut received, mut told) = (0, Instant::now());
    progress(0, size);
    while received < size {
        let Some(bytes) = answer.next(size - received).await else {
            let why = answer.failure().unwrap_or("the connection closed".into());
            return Err(failed(format!(
                "Only {received} of {size} bytes came: {why}"
            )));
        };
        received += bytes.len() as u64;
        file.write(bytes).await?;
        if told.elapsed() >= PROGRESS_EVERY {
            progress(received, size);
            told = Instant::now();
        }
    }
    let mut trailer = 0;
    while let Some(bytes) = answer.next(u64::MAX).await {
        trailer += bytes.len();
        if trailer > MAX_TRAILER {
            return Err(failed("The container sent more than one file.".into()));
        }
    }
    file.finish().await?;
    progress(size, size);
    Ok(Downloaded {
        size,
        warning: answer.failure(),
    })
}

fn failed(message: String) -> ConnectError {
    ConnectError::Failed { message }
}

/// Whether `path` can be downloaded: absolute, as a relative one could pass for an option of `tar`.
pub fn check(path: &str) -> Result<(), ConnectError> {
    if !path.starts_with('/') || path.ends_with('/') || path.contains('\0') {
        return Err(failed(
            "Enter the full path of a file, such as /var/log/app.log.".into(),
        ));
    }
    Ok(())
}

/// Why the exec failed; the container runtimes word a missing program each in their own way.
fn explained(container: &str, message: String) -> String {
    let missing = ["not found", "no such file or directory"];
    let lower = message.to_lowercase();
    if lower.contains("exec")
        && lower.contains("\"tar\"")
        && missing.iter().any(|why| lower.contains(why))
    {
        return format!(
            "The container {container} has no tar, which a download needs. A debug container beside it can read its files under /proc/1/root."
        );
    }
    message
}

/// What the exec sends: the archive on stdout, read in order, with what comes beside it kept apart.
struct Answer {
    messages: BoxStream<'static, Vec<u8>>,
    /// The message being read, from `at`.
    chunk: Vec<u8>,
    at: usize,
    stderr: Vec<u8>,
    status: Option<Status>,
}

impl Answer {
    /// The next bytes of stdout, at most `most`; None at its end.
    async fn next(&mut self, most: u64) -> Option<Vec<u8>> {
        while self.at >= self.chunk.len() {
            let message = self.messages.next().await?;
            match message.first() {
                Some(&STDOUT) => (self.chunk, self.at) = (message, 1),
                Some(&STDERR) => {
                    let room = MAX_STDERR - self.stderr.len();
                    self.stderr.extend(message[1..].iter().take(room));
                }
                Some(&STATUS) => {
                    self.status = serde_json::from_slice(&message[1..]).ok();
                    self.messages = futures::stream::empty().boxed();
                }
                _ => {}
            }
        }
        let left = self.chunk.len() - self.at;
        let length = usize::try_from(most).unwrap_or(usize::MAX).min(left);
        let bytes = self.chunk[self.at..self.at + length].to_vec();
        self.at += length;
        Some(bytes)
    }

    /// The next `length` bytes of stdout; None when it ends before.
    async fn exactly(&mut self, length: usize) -> Option<Vec<u8>> {
        let mut bytes = Vec::with_capacity(length);
        while bytes.len() < length {
            bytes.extend(self.next((length - bytes.len()) as u64).await?);
        }
        Some(bytes)
    }

    /// Reads up to the content of the first file, and returns its size; None when the archive holds no file.
    async fn file_size(&mut self) -> Result<Option<u64>, ConnectError> {
        let mut long_size = None;
        loop {
            let Some(block) = self.exactly(BLOCK).await else {
                return Ok(None);
            };
            if block.iter().all(|byte| *byte == 0) {
                // The end of an empty archive: `tar` says why on stderr, then the status comes.
                while self.next(u64::MAX).await.is_some() {}
                return Ok(None);
            }
            let header = Header::from_byte_slice(&block);
            let size = header.entry_size().ok().filter(|_| is_header(&block));
            let Some(size) = size else {
                return Err(failed(
                    "What the container sent is not a tar archive.".into(),
                ));
            };
            match header.entry_type() {
                EntryType::Regular | EntryType::Continuous => {
                    return Ok(Some(long_size.unwrap_or(size)));
                }
                EntryType::XHeader
                | EntryType::XGlobalHeader
                | EntryType::GNULongName
                | EntryType::GNULongLink
                    if size <= MAX_EXTENDED =>
                {
                    let padded = (size as usize).next_multiple_of(BLOCK);
                    let Some(extended) = self.exactly(padded).await else {
                        return Ok(None);
                    };
                    if header.entry_type() == EntryType::XHeader {
                        // A size over 8 GB does not fit the header of the file.
                        long_size = PaxExtensions::new(&extended[..size as usize])
                            .flatten()
                            .find(|record| record.key() == Ok("size"))
                            .and_then(|record| record.value().ok()?.parse().ok());
                    }
                }
                EntryType::Directory => {
                    return Err(failed(
                        "It is a directory. Enter the path of one file.".into(),
                    ));
                }
                _ => return Err(failed("It is not a regular file.".into())),
            }
        }
    }

    /// Why the command failed, in the words of `tar` when it has some; None when it ended well or sent no status.
    fn failure(&self) -> Option<String> {
        let status = self.status.as_ref()?;
        if status.status.as_deref() == Some("Success") {
            return None;
        }
        let said = String::from_utf8_lossy(&self.stderr).trim().to_owned();
        if !said.is_empty() {
            return Some(said);
        }
        let why = status.message.clone().or_else(|| status.reason.clone());
        Some(why.unwrap_or("the command failed".into()))
    }
}

/// Whether the checksum of the header `block` is right: the sum of its bytes, those of the checksum as spaces.
fn is_header(block: &[u8]) -> bool {
    const CHECKSUM: std::ops::Range<usize> = 148..156;
    let sum = block
        .iter()
        .enumerate()
        .map(|(at, byte)| u32::from(if CHECKSUM.contains(&at) { b' ' } else { *byte }));
    Header::from_byte_slice(block).cksum().ok() == Some(sum.sum())
}

/// Writes a new file beside `local` on a thread of its own, and moves it there at the end.
struct Writer {
    chunks: mpsc::Sender<Vec<u8>>,
    written: tokio::task::JoinHandle<std::io::Result<Partial>>,
    local: PathBuf,
}

impl Writer {
    fn create(local: &Path) -> Result<Self, ConnectError> {
        let mut partial = Partial::create(local)?;
        let (chunks, mut waiting) = mpsc::channel::<Vec<u8>>(WRITES_AHEAD);
        let written = tokio::task::spawn_blocking(move || {
            while let Some(chunk) = waiting.blocking_recv() {
                partial.file.write_all(&chunk)?;
            }
            Ok(partial)
        });
        Ok(Self {
            chunks,
            written,
            local: local.to_owned(),
        })
    }

    async fn write(&mut self, chunk: Vec<u8>) -> Result<(), ConnectError> {
        if self.chunks.send(chunk).await.is_err() {
            // The thread stopped on an error, such as a full disk.
            (&mut self.written).await??;
        }
        Ok(())
    }

    async fn finish(self) -> Result<(), ConnectError> {
        drop(self.chunks);
        let partial = self.written.await??;
        let local = self.local;
        Ok(tokio::task::spawn_blocking(move || partial.keep(&local)).await??)
    }
}

/// A file that goes away unless it is kept.
struct Partial {
    // Closed before `path` is removed, which Windows asks for.
    file: File,
    path: Unkept,
}

struct Unkept(Option<PathBuf>);

impl Drop for Unkept {
    fn drop(&mut self) {
        if let Some(path) = &self.0 {
            let _ = std::fs::remove_file(path);
        }
    }
}

impl Partial {
    fn create(local: &Path) -> std::io::Result<Self> {
        let now = SystemTime::now().duration_since(UNIX_EPOCH);
        let nanos = now.unwrap_or_default().as_nanos();
        let mut name = std::ffi::OsString::from(".");
        name.push(local.file_name().unwrap_or_default());
        name.push(format!(".{nanos}.partial"));
        let path = local.with_file_name(name);
        // `create_new` fails on a file or a link that is already there.
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        Ok(Self {
            file,
            path: Unkept(Some(path)),
        })
    }

    fn keep(self, local: &Path) -> std::io::Result<()> {
        let Self { file, mut path } = self;
        file.sync_all()?;
        drop(file);
        if let Some(partial) = &path.0 {
            std::fs::rename(partial, local)?;
        }
        path.0 = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::exec_fake::{self, Output};

    /// An empty folder of the test, with an older file `saved` the download replaces.
    fn folder(name: &str) -> PathBuf {
        let folder =
            std::env::temp_dir().join(format!("binnacle-files-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("saved"), "older").unwrap();
        folder
    }

    fn names(folder: &Path) -> Vec<String> {
        let files = std::fs::read_dir(folder).unwrap().flatten();
        files
            .map(|file| file.file_name().to_string_lossy().into_owned())
            .collect()
    }

    /// The thread that writes removes its file once it has written the chunks it holds.
    async fn only_the_older_file(folder: &Path) {
        for _ in 0..250 {
            if names(folder) == ["saved"] {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(names(folder), ["saved"]);
        assert_eq!(std::fs::read(folder.join("saved")).unwrap(), b"older");
    }

    fn header(kind: EntryType, size: u64) -> Header {
        let mut header = Header::new_gnu();
        header.set_path("var/log/app.log").unwrap();
        header.set_entry_type(kind);
        header.set_size(size);
        header.set_mode(0o777);
        header.set_cksum();
        header
    }

    fn entry(kind: EntryType, content: &[u8]) -> Vec<u8> {
        let mut entry = header(kind, content.len() as u64).as_bytes().to_vec();
        entry.extend(content);
        entry.resize(entry.len().next_multiple_of(BLOCK), 0);
        entry
    }

    /// Downloads `path` from a container that answers as `serve` does.
    async fn downloaded<F: Future<Output = ()> + Send + 'static>(
        folder: &Path,
        path: &str,
        serve: impl FnOnce(String, Output) -> F + Send + 'static,
    ) -> (Result<Downloaded, String>, Vec<(u64, u64)>) {
        let (client, mut execs) = exec_fake::server().await;
        let server = tokio::spawn(async move {
            if let Some(exec) = execs.recv().await {
                // Its input stays open until the client leaves.
                let _input = exec.input;
                serve(exec.uri, exec.output).await;
            }
        });
        let mut told = Vec::new();
        let local = folder.join("saved");
        let result = download(
            &client,
            "shop",
            "api-1",
            "api",
            path,
            &local,
            |received, size| told.push((received, size)),
        )
        .await;
        server.abort();
        let result = result.map_err(|error| match error {
            ConnectError::Failed { message } => message,
            other => panic!("{other:?}"),
        });
        (result, told)
    }

    const FAILED: &[u8] = br#"{"metadata":{},"status":"Failure","message":"command terminated with non-zero exit code"}"#;

    #[tokio::test]
    async fn saves_a_large_file_byte_for_byte_and_nothing_else_of_the_archive() {
        let folder = folder("whole");
        let content: Vec<u8> = (0..3_000_001u32).map(|at| (at % 251) as u8).collect();
        let sent = content.clone();
        let (result, told) = downloaded(&folder, "/var/log/a b;$(id).log", |uri, mut output| async move {
            // One argument, whatever it holds.
            assert!(uri.contains("command=tar&command=chf&command=-&command=%2Fvar%2Flog%2Fa+b%3B%24%28id%29.log"), "{uri}");
            assert!(uri.contains("container=api") && !uri.contains("tty=true"), "{uri}");
            let mut archive = entry(EntryType::GNULongName, b"../../../../etc/passwd\0");
            archive.extend(entry(EntryType::Regular, &sent));
            archive.extend(entry(EntryType::Symlink, b""));
            archive.extend(entry(EntryType::Regular, b"second"));
            archive.extend([0; 1024]);
            for chunk in archive.chunks(30_001) {
                output.send(STDOUT, chunk).await;
            }
            output.succeed().await;
        })
        .await;
        let size = content.len() as u64;
        assert_eq!(
            result,
            Ok(Downloaded {
                size,
                warning: None
            })
        );
        assert!(std::fs::read(folder.join("saved")).unwrap() == content);
        assert_eq!(names(&folder), ["saved"]);
        assert_eq!((told[0], *told.last().unwrap()), ((0, size), (size, size)));
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[tokio::test]
    async fn keeps_the_older_file_when_the_download_fails() {
        let folder = folder("failed");
        /// The error, then what comes on stdout, on stderr and as the status.
        type Case = (&'static str, Vec<u8>, &'static [u8], &'static [u8]);
        let cases: [Case; 6] = [
            ("Only 100 of 5000 bytes came: command terminated with non-zero exit code", [header(EntryType::Regular, 5000).as_bytes().to_vec(), vec![1; 100]].concat(), b"", FAILED),
            ("It is a directory. Enter the path of one file.", entry(EntryType::Directory, b""), b"", FAILED),
            ("It is not a regular file.", entry(EntryType::Symlink, b""), b"", FAILED),
            ("tar: /x: No such file or directory", vec![0; 1024], b"tar: /x: No such file or directory\n", FAILED),
            ("What the container sent is not a tar archive.", b"hello ".repeat(200), b"", FAILED),
            ("The container api has no tar, which a download needs. A debug container beside it can read its files under /proc/1/root.", Vec::new(), b"",
                br#"{"metadata":{},"status":"Failure","reason":"InternalError","message":"Internal error occurred: failed to exec in container: OCI runtime exec failed: exec failed: unable to start container process: exec: \"tar\": executable file not found in $PATH: unknown"}"#),
        ];
        for (expected, archive, stderr, status) in cases {
            let (result, _) = downloaded(&folder, "/x", move |_, mut output| async move {
                output.send(STDERR, stderr).await;
                output.send(STDOUT, &archive).await;
                output.send(STATUS, status).await;
            })
            .await;
            assert_eq!(result, Err(expected.to_owned()));
            only_the_older_file(&folder).await;
        }
        // The connection drops in the middle of the file.
        let (result, _) = downloaded(&folder, "/x", |_, mut output| async move {
            output
                .send(STDOUT, header(EntryType::Regular, 5000).as_bytes())
                .await;
        })
        .await;
        assert_eq!(
            result,
            Err("Only 0 of 5000 bytes came: the connection closed".into())
        );
        only_the_older_file(&folder).await;
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[tokio::test]
    async fn keeps_a_whole_file_with_what_tar_warned_about() {
        let folder = folder("warned");
        let (result, _) = downloaded(&folder, "/x", |_, mut output| async move {
            output
                .send(STDOUT, &entry(EntryType::Regular, b"line\n"))
                .await;
            output
                .send(STDERR, b"tar: /x: file changed as we read it\n")
                .await;
            output.send(STATUS, FAILED).await;
        })
        .await;
        let warning = Some("tar: /x: file changed as we read it".to_owned());
        assert_eq!(result, Ok(Downloaded { size: 5, warning }));
        assert_eq!(std::fs::read(folder.join("saved")).unwrap(), b"line\n");
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[tokio::test]
    async fn a_cancelled_download_leaves_nothing() {
        let folder = folder("cancelled");
        let endless = downloaded(&folder, "/x", |_, mut output| async move {
            output
                .send(
                    STDOUT,
                    header(EntryType::Regular, u32::MAX.into()).as_bytes(),
                )
                .await;
            while output.send(STDOUT, &[1; 4096]).await {}
        });
        assert!(
            tokio::time::timeout(Duration::from_millis(500), endless)
                .await
                .is_err()
        );
        only_the_older_file(&folder).await;
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn takes_an_absolute_path_only() {
        for path in ["", "app.log", "--to-command=id", "/var/log/"] {
            assert!(check(path).is_err(), "{path}");
        }
        assert_eq!(check("/var/log/app.log"), Ok(()));
    }

    #[tokio::test]
    async fn reads_a_size_over_8_gb_from_the_extended_header() {
        let mut archive = vec![STDOUT];
        archive.extend(entry(EntryType::XHeader, b"19 size=9663676416\n"));
        archive.extend(entry(EntryType::Regular, b""));
        let mut answer = Answer {
            messages: futures::stream::iter([archive]).boxed(),
            chunk: Vec::new(),
            at: 0,
            stderr: Vec::new(),
            status: None,
        };
        assert_eq!(answer.file_size().await, Ok(Some(9 * 1024 * 1024 * 1024)));
    }
}
