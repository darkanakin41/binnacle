//! Pod shells: an interactive exec with a terminal, whose output goes to a callback as it arrives.
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use k8s_openapi::api::core::v1::Pod;
use kube::Client;
use kube::api::{Api, AttachParams, TerminalSize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

use crate::ConnectError;

/// bash when the image has it, else sh, like k9s; an image without sh cannot open a shell. It first prints its process
/// id in an OSC sequence, which terminals ignore, so a closed session can hang it up.
const SHELL: [&str; 3] = [
    "/bin/sh",
    "-c",
    r"printf '\033]7770;%s\007' $$; command -v bash >/dev/null && exec bash || exec sh",
];
const PID_MARK: &[u8] = b"\x1b]7770;";
const OUTPUT_BUFFER: usize = 64 * 1024;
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
    /// The session tasks still running: 1 while the connection is open.
    pub live: Arc<AtomicUsize>,
}

impl ShellSession {
    /// Opens a shell in `container` (the only one when None) of `pod`, sized `columns` x `rows`. Call it inside the
    /// Tokio runtime.
    pub async fn open(
        client: &Client,
        namespace: &str,
        pod: &str,
        container: Option<&str>,
        (columns, rows): (u16, u16),
        mut on_event: impl FnMut(ShellEvent) + Send + 'static,
    ) -> Result<Self, ConnectError> {
        let mut params = AttachParams::interactive_tty().max_stdout_buf_size(OUTPUT_BUFFER);
        if let Some(container) = container {
            params = params.container(container);
        }
        let pods = Api::<Pod>::namespaced(client.clone(), namespace);
        let mut process = pods.exec(pod, SHELL, &params).await?;
        let (mut stdin, mut stdout) = (process.stdin().unwrap(), process.stdout().unwrap());
        let mut sizes = process.terminal_size().unwrap();
        let status = process.take_status().unwrap();
        let (input, mut inputs) = mpsc::unbounded_channel();
        input
            .send(Input::Resize(TerminalSize {
                width: columns,
                height: rows,
            }))
            .expect("the receiver is alive");
        let live = Arc::new(AtomicUsize::new(1));
        let running = Running(live.clone());
        let (pod, container) = (pod.to_owned(), container.map(str::to_owned));
        tokio::spawn(async move {
            let _running = running;
            let _process = process;
            // Output is sent as it arrives, not in 100 ms batches like the other streams: the echo of a key must not
            // wait.
            let mut pid = None;
            let output = async {
                let mut buffer = vec![0; OUTPUT_BUFFER];
                while let Ok(read @ 1..) = stdout.read(&mut buffer).await {
                    pid = pid.or_else(|| shell_pid(&buffer[..read]));
                    on_event(ShellEvent::Output(buffer[..read].to_vec()));
                }
            };
            // In the same task but apart from the output, so a long paste never waits for the output to drain.
            let keys = async {
                use futures::SinkExt;
                while let Some(input) = inputs.recv().await {
                    let sent = match input {
                        Input::Keys(keys) => stdin.write_all(&keys).await.is_ok(),
                        Input::Resize(size) => sizes.send(size).await.is_ok(),
                    };
                    if !sent {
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
            let status = status.await;
            let message = match status {
                Some(status) if status.status.as_deref() == Some("Success") => None,
                Some(status) => status.message.or(status.reason),
                None => Some("the connection closed".to_owned()),
            };
            on_event(ShellEvent::Ended { message });
        });
        Ok(Self { input, live })
    }

    /// Sends keys, as the terminal encodes them, to the shell.
    pub fn write(&self, keys: Vec<u8>) {
        // A send fails only after the session ended, which the view already learned.
        let _ = self.input.send(Input::Keys(keys));
    }

    pub fn resize(&self, columns: u16, rows: u16) {
        let _ = self.input.send(Input::Resize(TerminalSize {
            width: columns,
            height: rows,
        }));
    }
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
    use super::*;

    #[test]
    fn reads_the_process_id_the_shell_prints_first() {
        assert_eq!(shell_pid(b"\x1b]7770;4012\x07bash-5.2# "), Some(4012));
        assert_eq!(shell_pid(b"bash-5.2# "), None);
    }
}
