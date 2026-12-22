//! Integration tests of the pod shells against the k3d cluster; see tests/auth.rs for how `make it` runs them.
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use binnacle_kube::files::download;
use binnacle_kube::shell::{ShellEvent, ShellSession};
use binnacle_kube::{Kubeconfig, client};
use k8s_openapi::api::core::v1::{Namespace, Pod, ServiceAccount};
use kube::Client;
use kube::api::{Api, DeleteParams, PostParams};
use serde_json::json;

async fn k3d() -> Client {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap()
}

/// A failed test leaves its namespace behind; the time keeps the next run apart.
async fn namespace(client: &Client, prefix: &str) -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let name = format!("{prefix}-{}", now.unwrap().as_millis());
    let namespace: Namespace =
        serde_json::from_value(json!({ "metadata": { "name": name } })).unwrap();
    Api::<Namespace>::all(client.clone())
        .create(&PostParams::default(), &namespace)
        .await
        .unwrap();
    // The API server refuses a pod until a controller creates the namespace's default ServiceAccount.
    let accounts = Api::<ServiceAccount>::namespaced(client.clone(), &name);
    let start = Instant::now();
    while accounts.get_opt("default").await.unwrap().is_none() {
        assert!(
            start.elapsed() < Duration::from_secs(60),
            "the default ServiceAccount exists within 60 s"
        );
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    name
}

/// Starts a pod of `image` that sleeps, and waits until it runs.
async fn sleeper(client: &Client, namespace: &str, name: &str, image: &str) {
    let pod: Pod = serde_json::from_value(json!({
        "metadata": { "name": name },
        "spec": {
            "terminationGracePeriodSeconds": 0,
            "containers": [{ "name": "main", "image": image, "command": ["sleep", "3600"] }],
        },
    }))
    .unwrap();
    let pods = Api::<Pod>::namespaced(client.clone(), namespace);
    pods.create(&PostParams::default(), &pod).await.unwrap();
    let start = Instant::now();
    while pods
        .get(name)
        .await
        .unwrap()
        .status
        .and_then(|status| status.phase)
        != Some("Running".into())
    {
        assert!(
            start.elapsed() < Duration::from_secs(180),
            "{name} runs within 180 s"
        );
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

async fn stopped(live: &AtomicUsize) {
    let start = Instant::now();
    while live.load(Ordering::SeqCst) != 0 {
        assert!(
            start.elapsed() < Duration::from_secs(5),
            "the session task stopped"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// A session with what it printed, and a line when it ended.
struct Shell {
    session: ShellSession,
    output: Arc<Mutex<String>>,
}

async fn open(client: &Client, namespace: &str, pod: &str) -> Shell {
    let output = Arc::new(Mutex::new(String::new()));
    let printed = output.clone();
    let session = ShellSession::open(client, namespace, pod, None, (80, 24), move |event| {
        let mut printed = printed.lock().unwrap();
        match event {
            ShellEvent::Output(bytes) => printed.push_str(&String::from_utf8_lossy(&bytes)),
            ShellEvent::Ended { message } => printed.push_str(&format!("\n[ended: {message:?}]")),
        }
    })
    .await
    .unwrap();
    Shell { session, output }
}

impl Shell {
    /// Runs `command` and waits for `expected` in the output after it. The command line never holds `expected`, as
    /// the terminal echoes it.
    async fn run(&self, command: &str, expected: &str) -> String {
        let from = self.output.lock().unwrap().len();
        self.session.write(format!("{command}\n").into_bytes());
        let start = Instant::now();
        loop {
            let output = self.output.lock().unwrap()[from..].to_owned();
            if output.contains(expected) {
                return output;
            }
            assert!(
                start.elapsed() < Duration::from_secs(20),
                "{expected:?} after {command:?}, got {output:?}"
            );
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn runs_commands_resizes_and_closes_with_the_session() {
    let client = k3d().await;
    let namespace = namespace(&client, "binnacle-it-shell").await;
    sleeper(&client, &namespace, "busybox", "busybox:1.37").await;
    sleeper(&client, &namespace, "bash", "bash:5.2").await;

    // busybox has no bash: the shell falls back to sh.
    let shell = open(&client, &namespace, "busybox").await;
    shell.run("echo shell=$0 sum=$((40+2))", "sum=42").await;
    assert!(shell.output.lock().unwrap().contains("shell=sh"));
    shell.run("stty size | tr ' ' x", "24x80").await;
    shell.session.resize(120, 40);
    // The resize and the keys travel on separate channels, so the command may run first; it waits for the resize.
    shell
        .run(
            "until stty size | grep -q '40 120'; do sleep 0.1; done; stty size | tr ' ' x",
            "40x120",
        )
        .await;
    let pid = shell.run("echo pid=$$ end=$((1+1))", "end=2").await;
    let pid = pid
        .rsplit("pid=")
        .next()
        .unwrap()
        .split(' ')
        .next()
        .unwrap();
    let pid: u32 = pid.parse().unwrap();

    // Dropping the session stops its task, and the shell in the container hangs up.
    let live = shell.session.live.clone();
    assert_eq!(live.load(Ordering::SeqCst), 1);
    drop(shell);
    stopped(&live).await;
    let watcher = open(&client, &namespace, "busybox").await;
    watcher
        .run(
            &format!("while kill -0 {pid} 2>/dev/null; do sleep 0.2; done; echo gone-$(({pid}+0))"),
            &format!("gone-{pid}"),
        )
        .await;

    // Exiting the shell ends the session cleanly.
    watcher.run("exit", "[ended: None]").await;
    stopped(&watcher.session.live).await;

    let bash = open(&client, &namespace, "bash").await;
    bash.run("echo shell=$0 sum=$((40+2))", "sum=42").await;
    assert!(bash.output.lock().unwrap().contains("shell=bash"));

    // A download follows a link in the container, and says so when the image has no tar.
    let shell = open(&client, &namespace, "busybox").await;
    let made = "seq 200000 > '/tmp/a b'; ln -s '/tmp/a b' /tmp/link; echo made=$((1+1))";
    shell.run(made, "made=2").await;
    let local = std::env::temp_dir().join(&namespace);
    let save = || {
        download(
            &client,
            &namespace,
            "busybox",
            "main",
            "/tmp/link",
            &local,
            |_, _| {},
        )
    };
    save().await.unwrap();
    let lines: String = (1..=200_000).map(|line| format!("{line}\n")).collect();
    assert!(std::fs::read_to_string(&local).unwrap() == lines);
    std::fs::remove_file(&local).unwrap();
    shell.run("rm /bin/tar; echo gone=$((1+1))", "gone=2").await;
    let error = format!("{:?}", save().await.unwrap_err());
    assert!(error.contains("The container main has no tar"), "{error}");
    assert!(!local.exists());

    Api::<Namespace>::all(client.clone())
        .delete(&namespace, &DeleteParams::default())
        .await
        .unwrap();
}
