//! Integration tests of the pod log streams against the k3d cluster; see tests/auth.rs for how `make it` runs them.
//! `make it` installs the kwok controller, which runs the 400 pods of the cap test on a fake node without containers.
use std::panic::AssertUnwindSafe;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use binnacle_kube::logs::{LogOptions, LogQuery, LogStreams, MAX_STREAMS, Order, pods};
use binnacle_kube::{Kubeconfig, client};
use futures::FutureExt;
use k8s_openapi::api::apps::v1::Deployment;
use k8s_openapi::api::core::v1::{Namespace, Node, Pod, ServiceAccount};
use kube::Client;
use kube::api::{Api, DeleteParams, ListParams, PostParams, ResourceExt};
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

/// The process id repeats from one container to the next, and a failed test leaves its namespace behind.
async fn namespace(client: &Client, prefix: &str, labels: serde_json::Value) -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let name = format!("{prefix}-{}", now.unwrap().as_millis());
    let namespace: Namespace =
        serde_json::from_value(json!({ "metadata": { "name": name, "labels": labels } })).unwrap();
    Api::<Namespace>::all(client.clone())
        .create(&PostParams::default(), &namespace)
        .await
        .unwrap();
    // The API server refuses a pod until a controller creates the namespace's default ServiceAccount.
    let accounts = Api::<ServiceAccount>::namespaced(client.clone(), &name);
    wait_until(
        Duration::from_secs(60),
        "the default ServiceAccount exists",
        async || accounts.get_opt("default").await.unwrap().is_some(),
    )
    .await;
    name
}

async fn delete_namespace(client: &Client, name: &str) {
    Api::<Namespace>::all(client.clone())
        .delete(name, &DeleteParams::default())
        .await
        .unwrap();
}

/// Polls `check` every 200 ms until it holds, for at most `limit`.
async fn wait_until(limit: Duration, what: &str, mut check: impl AsyncFnMut() -> bool) {
    let start = Instant::now();
    while !check().await {
        assert!(start.elapsed() < limit, "{what} within {limit:?}");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster with kwok; run make it"]
async fn follows_at_most_the_stream_cap_of_a_400_pod_deployment() {
    let client = k3d().await;
    remove_cap_fakes(&client).await;
    let outcome = AssertUnwindSafe(follow_at_most_the_cap(client.clone()))
        .catch_unwind()
        .await;
    remove_cap_fakes(&client).await;
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

/// Labels the fake node and the namespace of the cap test, so that any run removes what a failed one left.
const CAP_FAKES: &str = "binnacle.dev/it=logcap";

/// Deletes the fake nodes and namespaces of the cap test, and waits until the nodes are gone, as other tests count
/// the nodes. The pod garbage collector removes the pods of a deleted node.
async fn remove_cap_fakes(client: &Client) {
    let fakes = ListParams::default().labels(CAP_FAKES);
    let nodes = Api::<Node>::all(client.clone());
    let namespaces = Api::<Namespace>::all(client.clone());
    for node in nodes.list(&fakes).await.unwrap() {
        nodes
            .delete(&node.name_any(), &DeleteParams::default())
            .await
            .unwrap();
    }
    for namespace in namespaces.list(&fakes).await.unwrap() {
        if namespace.metadata.deletion_timestamp.is_none() {
            delete_namespace(client, &namespace.name_any()).await;
        }
    }
    wait_until(
        Duration::from_secs(60),
        "the fake nodes are gone",
        async || nodes.list(&fakes).await.unwrap().items.is_empty(),
    )
    .await;
}

async fn follow_at_most_the_cap(client: Client) {
    let namespace = namespace(
        &client,
        "binnacle-it-logcap",
        json!({ "binnacle.dev/it": "logcap" }),
    )
    .await;
    // A node of its own, so the other tests count the k3d node only. The taint keeps the scheduler from placing their
    // pods on it; this test's pods name it instead.
    let node: Node = serde_json::from_value(json!({
        "metadata": { "name": namespace, "labels": { "binnacle.dev/it": "logcap" },
                      "annotations": { "kwok.x-k8s.io/node": "fake" } },
        "spec": { "taints": [{ "key": "kwok.x-k8s.io/node", "value": "fake", "effect": "NoSchedule" }] },
        "status": { "allocatable": { "cpu": "100", "memory": "100Gi", "pods": "1000" },
                    "capacity": { "cpu": "100", "memory": "100Gi", "pods": "1000" } },
    }))
    .unwrap();
    let nodes = Api::<Node>::all(client.clone());
    nodes.create(&PostParams::default(), &node).await.unwrap();
    let deployment: Deployment = serde_json::from_value(json!({
        "metadata": { "name": "web" },
        "spec": {
            "replicas": 400,
            "selector": { "matchLabels": { "app": "web" } },
            "template": {
                "metadata": { "labels": { "app": "web" } },
                "spec": {
                    "nodeName": namespace,
                    "containers": [{ "name": "web", "image": "fake" }],
                },
            },
        },
    }))
    .unwrap();
    Api::<Deployment>::namespaced(client.clone(), &namespace)
        .create(&PostParams::default(), &deployment)
        .await
        .unwrap();
    let mut listed = Vec::new();
    wait_until(Duration::from_secs(300), "400 pods", async || {
        listed = pods(&client, &namespace, "app=web", Order::Newest)
            .await
            .unwrap();
        listed.len() == 400
    })
    .await;
    let names: Vec<_> = listed.iter().map(|pod| pod.name.clone()).collect();

    // Every pod asked for, with the default cap, then with a cap above the most allowed.
    let streams = LogStreams::open(&client, &namespace, &names, &LogOptions::default());
    let followed: Vec<_> = streams
        .store
        .lock()
        .unwrap()
        .states()
        .iter()
        .map(|state| state.pod.to_owned())
        .collect();
    assert_eq!(followed, names[..5], "the 5 newest pods");
    let raised = LogStreams::open(
        &client,
        &namespace,
        &names,
        &LogOptions {
            max_streams: Some(400),
            ..Default::default()
        },
    );
    // kwok serves no logs, so each stream fails and retries; it keeps its place under the cap meanwhile.
    wait_until(
        Duration::from_secs(15),
        "every stream to answer",
        async || {
            let store = streams.store.lock().unwrap();
            store
                .states()
                .iter()
                .all(|state| state.error.is_some() || state.ended)
        },
    )
    .await;
    assert_eq!(streams.live.load(Ordering::SeqCst), 5);
    assert_eq!(raised.live.load(Ordering::SeqCst), MAX_STREAMS);

    let (live, raised_live) = (streams.live.clone(), raised.live.clone());
    drop((streams, raised));
    wait_until(Duration::from_secs(5), "no stream left", async || {
        live.load(Ordering::SeqCst) + raised_live.load(Ordering::SeqCst) == 0
    })
    .await;
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn follows_new_lines_until_the_view_closes() {
    let client = k3d().await;
    let namespace = namespace(&client, "binnacle-it-logs", json!({})).await;
    let pod: Pod = serde_json::from_value(json!({
        "metadata": { "name": "counter" },
        "spec": {
            "containers": [{
                "name": "counter",
                "image": "busybox:1.37",
                "command": ["sh", "-c", "i=0; while true; do i=$((i+1)); echo line $i; sleep 0.2; done"],
            }],
        },
    }))
    .unwrap();
    Api::<Pod>::namespaced(client.clone(), &namespace)
        .create(&PostParams::default(), &pod)
        .await
        .unwrap();

    // Opened before the container starts: the stream retries until it does.
    let streams = LogStreams::open(
        &client,
        &namespace,
        &["counter".into()],
        &LogOptions {
            tail: Some(3),
            ..Default::default()
        },
    );
    // A busy node may take minutes to pull the image and start the container; once it runs, the stream retries within
    // its longest delay, 30 s.
    let pods = Api::<Pod>::namespaced(client.clone(), &namespace);
    wait_until(Duration::from_secs(300), "the container runs", async || {
        let pod = pods.get("counter").await.unwrap();
        let statuses = pod.status.and_then(|status| status.container_statuses);
        statuses.is_some_and(|statuses| {
            statuses[0]
                .state
                .as_ref()
                .is_some_and(|state| state.running.is_some())
        })
    })
    .await;
    wait_until(Duration::from_secs(60), "10 lines", async || {
        streams
            .store
            .lock()
            .unwrap()
            .window(None, 100, &LogQuery::default())
            .total
            >= 10
    })
    .await;
    {
        let mut store = streams.store.lock().unwrap();
        let window = store.window(None, 100, &LogQuery::default());
        let numbers: Vec<u32> = window
            .lines
            .iter()
            .map(|line| line.text.strip_prefix("line ").unwrap().parse().unwrap())
            .collect();
        assert!(
            numbers.windows(2).all(|pair| pair[1] == pair[0] + 1),
            "in order without gaps or repeats: {numbers:?}"
        );
        assert!(window.lines[0].time.ends_with('Z'));
        // The last line: any other line that contains its text has a higher number, so it is not here yet.
        let last = LogQuery {
            search: window.lines.last().unwrap().text.to_uppercase(),
            ..LogQuery::default()
        };
        let last_row = window.total - 1;
        assert_eq!(store.window(None, 100, &last).matches, 1);
        assert_eq!(store.find(&last, 0).unwrap().row, last_row);
    }

    let live = streams.live.clone();
    assert_eq!(live.load(Ordering::SeqCst), 1);
    drop(streams);
    wait_until(Duration::from_secs(5), "the stream stopped", async || {
        live.load(Ordering::SeqCst) == 0
    })
    .await;
    delete_namespace(&client, &namespace).await;
}
