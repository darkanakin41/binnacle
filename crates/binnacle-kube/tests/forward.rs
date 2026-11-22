//! Integration tests of the port-forwards against the k3d cluster; see tests/auth.rs for how `make it` runs them.
use std::panic::AssertUnwindSafe;
use std::sync::atomic::Ordering;
use std::time::Duration;

use binnacle_kube::forward::{Forward, Target, TargetKind};
use binnacle_kube::{ConnectError, Kubeconfig, client};
use futures::FutureExt;
use k8s_openapi::api::apps::v1::Deployment;
use k8s_openapi::api::core::v1::{Namespace, Pod, Service, ServiceAccount};
use kube::Client;
use kube::api::{Api, DeleteParams, ListParams, PostParams, ResourceExt};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

async fn k3d() -> Client {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap()
}

/// Labels the namespace of the test, so that any run removes what a failed one left.
const FAKES: &str = "binnacle.dev/it=forward";

async fn remove_fakes(client: &Client) {
    let namespaces = Api::<Namespace>::all(client.clone());
    for namespace in namespaces
        .list(&ListParams::default().labels(FAKES))
        .await
        .unwrap()
    {
        if namespace.metadata.deletion_timestamp.is_none() {
            namespaces
                .delete(&namespace.name_any(), &DeleteParams::default())
                .await
                .unwrap();
        }
    }
}

/// Polls `check` every 500 ms for 180 s, as a new pod may pull its image first.
async fn eventually<F: AsyncFnMut() -> bool>(what: &str, mut check: F) {
    for _ in 0..360 {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    panic!("{what} within 180 s");
}

/// The body of an HTTP GET to 127.0.0.1:`port`, or None when the connection fails.
async fn fetch(port: u16) -> Option<String> {
    let mut socket = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .ok()?;
    socket.write_all(b"GET / HTTP/1.0\r\n\r\n").await.ok()?;
    let mut response = String::new();
    tokio::time::timeout(
        Duration::from_secs(10),
        socket.read_to_string(&mut response),
    )
    .await
    .ok()?
    .ok()?;
    Some(response.split_once("\r\n\r\n")?.1.trim().to_owned())
}

/// The name of the ready pod of the deployment, other than `except`.
async fn ready_pod(pods: &Api<Pod>, except: Option<&str>) -> Option<String> {
    pods.list(&ListParams::default().labels("app=web"))
        .await
        .unwrap()
        .into_iter()
        .find(|pod| {
            pod.metadata.deletion_timestamp.is_none()
                && Some(pod.name_any().as_str()) != except
                && pod
                    .status
                    .as_ref()
                    .and_then(|status| status.conditions.as_ref())
                    .is_some_and(|conditions| {
                        conditions
                            .iter()
                            .any(|c| c.type_ == "Ready" && c.status == "True")
                    })
        })
        .map(|pod| pod.name_any())
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn a_service_forward_survives_a_pod_restart_and_closes_when_dropped() {
    let client = k3d().await;
    remove_fakes(&client).await;
    let outcome = AssertUnwindSafe(forward_through_a_restart(client.clone()))
        .catch_unwind()
        .await;
    remove_fakes(&client).await;
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

async fn forward_through_a_restart(client: Client) {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let ns = format!("binnacle-it-forward-{}", now.unwrap().as_millis());
    let namespace: Namespace = serde_json::from_value(
        json!({ "metadata": { "name": ns, "labels": { "binnacle.dev/it": "forward" } } }),
    )
    .unwrap();
    Api::<Namespace>::all(client.clone())
        .create(&PostParams::default(), &namespace)
        .await
        .unwrap();
    // The API server refuses a pod until a controller creates the namespace's default ServiceAccount.
    let accounts = Api::<ServiceAccount>::namespaced(client.clone(), &ns);
    eventually("the default ServiceAccount exists", async || {
        accounts.get_opt("default").await.unwrap().is_some()
    })
    .await;

    // Each pod answers with its own name, so a fetch shows which pod it went through.
    let deployment: Deployment = serde_json::from_value(json!({
        "metadata": { "name": "web" },
        "spec": {
            "replicas": 1,
            "selector": { "matchLabels": { "app": "web" } },
            "template": {
                "metadata": { "labels": { "app": "web" } },
                "spec": {
                    "terminationGracePeriodSeconds": 0,
                    "containers": [{
                        "name": "main",
                        "image": "busybox:1.37",
                        "command": ["sh", "-c", "mkdir /www && hostname > /www/index.html && exec httpd -f -p 8080 -h /www"],
                        "ports": [{ "name": "http", "containerPort": 8080 }],
                        "readinessProbe": { "tcpSocket": { "port": "http" }, "periodSeconds": 1 },
                    }],
                },
            },
        },
    }))
    .unwrap();
    Api::<Deployment>::namespaced(client.clone(), &ns)
        .create(&PostParams::default(), &deployment)
        .await
        .unwrap();
    let service: Service = serde_json::from_value(json!({
        "metadata": { "name": "web" },
        "spec": { "selector": { "app": "web" }, "ports": [{ "port": 80, "targetPort": "http" }] },
    }))
    .unwrap();
    Api::<Service>::namespaced(client.clone(), &ns)
        .create(&PostParams::default(), &service)
        .await
        .unwrap();
    let pods = Api::<Pod>::namespaced(client.clone(), &ns);
    eventually("a pod is ready", async || {
        ready_pod(&pods, None).await.is_some()
    })
    .await;
    let first = ready_pod(&pods, None).await.unwrap();

    let target = |kind, name: &str, port| Target {
        namespace: ns.clone(),
        kind,
        name: name.to_owned(),
        port,
    };
    let forward = Forward::start(&client, target(TargetKind::Service, "web", 80), 0)
        .await
        .unwrap();
    let port = forward.local_port;
    assert_eq!(fetch(port).await.as_deref(), Some(first.as_str()));
    assert_eq!(forward.status().pod.as_deref(), Some(first.as_str()));

    // A second forward to the same local port is refused; a pod forward reaches the pod by name.
    let taken = Forward::start(&client, target(TargetKind::Pod, &first, 8080), port).await;
    assert!(
        matches!(&taken, Err(ConnectError::Failed { message }) if message.contains("already used")),
        "{:?}",
        taken.err()
    );
    let direct = Forward::start(&client, target(TargetKind::Pod, &first, 8080), 0)
        .await
        .unwrap();
    assert_eq!(
        fetch(direct.local_port).await.as_deref(),
        Some(first.as_str())
    );
    drop(direct);

    // The pod restarts as a new one: the same forward reaches it.
    pods.delete(&first, &DeleteParams::default()).await.unwrap();
    eventually(
        "the forward reaches the new pod",
        async || matches!(fetch(port).await, Some(body) if !body.is_empty() && body != first),
    )
    .await;
    let second = ready_pod(&pods, Some(&first)).await.unwrap();
    assert_eq!(fetch(port).await.as_deref(), Some(second.as_str()));
    assert_eq!(forward.status().pod.as_deref(), Some(second.as_str()));

    // Dropping the forward stops its tasks and closes the local port.
    let live = forward.live.clone();
    eventually("only the listener runs between connections", async || {
        live.load(Ordering::SeqCst) == 1
    })
    .await;
    // A connection still open when the forward stops is closed too.
    let mut open = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    eventually("the open connection runs", async || {
        live.load(Ordering::SeqCst) == 2
    })
    .await;
    drop(forward);
    eventually("the forward tasks stopped", async || {
        live.load(Ordering::SeqCst) == 0
    })
    .await;
    let closed = tokio::time::timeout(Duration::from_secs(10), open.read(&mut [0; 16])).await;
    assert!(
        matches!(closed, Ok(Ok(0) | Err(_))),
        "the open connection is closed"
    );
    assert!(
        tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .is_err(),
        "the local port is closed"
    );
}
