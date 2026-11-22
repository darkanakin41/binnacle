//! Integration tests of the watch manager against the k3d cluster; see tests/auth.rs for how `make it` runs them.
use std::panic::AssertUnwindSafe;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use binnacle_kube::store::{Entry, Sent, TableStore};
use binnacle_kube::{
    Kubeconfig, Outage, Subscription, Update, WatchManager, WatchSettings, client,
};
use futures::FutureExt;
use k8s_openapi::api::core::v1::{ConfigMap, Event, Namespace};
use kube::api::{Api, DeleteParams, PostParams};
use kube::core::{ApiResource, WatchEvent};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;

const LINGER: Duration = Duration::from_secs(1);

fn k3d() -> (Kubeconfig, String) {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    (kubeconfig, context)
}

fn manager(kubeconfig: Kubeconfig) -> WatchManager {
    WatchManager::new(
        kubeconfig,
        Default::default(),
        WatchSettings {
            linger: LINGER,
            page_size: 2,
            ..Default::default()
        },
    )
}

/// The process id repeats from one container to the next, and a failed test leaves its namespace behind.
fn unique(prefix: &str) -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    format!("{prefix}-{}", now.unwrap().as_millis())
}

/// A fresh namespace with `count` ConfigMaps, plus the kube-root-ca.crt one every namespace gets.
async fn namespace_with_config_maps(name: &str, count: usize) -> Api<ConfigMap> {
    let (kubeconfig, context) = k3d();
    let client = client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap();
    let mut namespace = Namespace::default();
    namespace.metadata.name = Some(name.into());
    Api::<Namespace>::all(client.clone())
        .create(&PostParams::default(), &namespace)
        .await
        .unwrap();
    let config_maps = Api::<ConfigMap>::namespaced(client, name);
    for i in 0..count {
        create_config_map(&config_maps, &format!("cm-{i}")).await;
    }
    // The root CA publisher adds its ConfigMap shortly after the namespace exists.
    while config_maps
        .get_opt("kube-root-ca.crt")
        .await
        .unwrap()
        .is_none()
    {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    config_maps
}

async fn create_config_map(config_maps: &Api<ConfigMap>, name: &str) {
    let mut config_map = ConfigMap::default();
    config_map.metadata.name = Some(name.into());
    config_maps
        .create(&PostParams::default(), &config_map)
        .await
        .unwrap();
}

async fn delete_namespace(name: &str) {
    let (kubeconfig, context) = k3d();
    let client = client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap();
    Api::<Namespace>::all(client)
        .delete(name, &DeleteParams::default())
        .await
        .unwrap();
}

async fn config_maps_kind(manager: &WatchManager, context: &str) -> ApiResource {
    let kinds = manager.kinds(context).await.unwrap();
    // TokenReviews are served but cannot be listed, so no view could show them.
    assert!(!kinds.iter().any(|kind| kind.resource.kind == "TokenReview"));
    kinds
        .iter()
        .find(|kind| kind.resource.kind == "ConfigMap")
        .expect("discovery lists ConfigMaps")
        .resource
        .clone()
}

async fn next(subscription: &mut Subscription) -> Update {
    tokio::time::timeout(Duration::from_secs(15), subscription.updates.recv())
        .await
        .expect("an update within 15 s")
        .expect("the watch is running")
}

/// Receives pages until they hold `rows` rows, and returns how many pages that took.
async fn read_list(subscription: &mut Subscription, rows: usize) -> usize {
    let (mut seen, mut pages) = (0, 0);
    while seen < rows {
        match next(subscription).await {
            Update::Page(table) => {
                seen += table["rows"].as_array().unwrap().len();
                pages += 1;
            }
            other => panic!("expected a page, got {other:?}"),
        }
    }
    assert_eq!(seen, rows);
    pages
}

fn name_of(table: &serde_json::Value) -> &str {
    table["rows"][0]["object"]["metadata"]["name"]
        .as_str()
        .unwrap()
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn watches_start_and_stop_with_subscriptions() {
    let namespace = unique("binnacle-it-watch");
    let config_maps = namespace_with_config_maps(&namespace, 5).await;
    let (kubeconfig, context) = k3d();
    let manager = manager(kubeconfig);
    let kind = config_maps_kind(&manager, &context).await;

    let mut first = manager
        .subscribe(&context, &kind, Some(&namespace))
        .await
        .unwrap();
    assert_eq!(manager.open_watches(), 1);
    assert_eq!(read_list(&mut first, 6).await, 3, "6 rows in pages of 2");

    // A second view of the same kind and namespace shares the watch and gets the rows the first one has.
    let mut second = manager
        .subscribe(&context, &kind, Some(&namespace))
        .await
        .unwrap();
    assert_eq!(manager.open_watches(), 1);
    assert_eq!(read_list(&mut second, 6).await, 1);

    create_config_map(&config_maps, "added").await;
    for subscription in [&mut first, &mut second] {
        match next(subscription).await {
            Update::Event(WatchEvent::Added(table)) => assert_eq!(name_of(&table), "added"),
            other => panic!("expected the added ConfigMap, got {other:?}"),
        }
    }

    drop(first);
    drop(second);
    assert_eq!(manager.open_watches(), 1, "the watch lingers");

    // A view that comes back within the linger time keeps the watch.
    tokio::time::sleep(LINGER / 2).await;
    let back = manager
        .subscribe(&context, &kind, Some(&namespace))
        .await
        .unwrap();
    tokio::time::sleep(LINGER).await;
    assert_eq!(manager.open_watches(), 1);

    drop(back);
    tokio::time::sleep(LINGER + Duration::from_millis(500)).await;
    assert_eq!(manager.open_watches(), 0);

    delete_namespace(&namespace).await;
}

/// A TCP proxy to the API server whose open connections the test can cut. While `down`, it closes every new connection
/// at once, like a cluster that is gone.
struct Proxy {
    port: u16,
    cut: Arc<Notify>,
    connections: Arc<AtomicUsize>,
    down: Arc<AtomicBool>,
}

async fn proxy(upstream: String) -> Proxy {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let cut = Arc::new(Notify::new());
    let connections = Arc::new(AtomicUsize::new(0));
    let down = Arc::new(AtomicBool::new(false));
    let (accept_cut, accepted, refused) = (cut.clone(), connections.clone(), down.clone());
    tokio::spawn(async move {
        loop {
            let (mut inbound, _) = listener.accept().await.unwrap();
            if refused.load(Ordering::SeqCst) {
                continue;
            }
            accepted.fetch_add(1, Ordering::SeqCst);
            let mut outbound = TcpStream::connect(&upstream).await.unwrap();
            let cut = accept_cut.clone();
            tokio::spawn(async move {
                tokio::select! {
                    _ = tokio::io::copy_bidirectional(&mut inbound, &mut outbound) => {}
                    _ = cut.notified() => {}
                }
            });
        }
    });
    Proxy {
        port,
        cut,
        connections,
        down,
    }
}

/// The k3d kubeconfig and context, through a proxy of their own.
async fn proxied() -> (Kubeconfig, String, Proxy) {
    let (mut kubeconfig, context) = k3d();
    let cluster = kubeconfig.clusters[0].cluster.as_mut().unwrap();
    let server = cluster.server.take().unwrap();
    let proxy = proxy(server.trim_start_matches("https://").to_owned()).await;
    // The API server certificate names 127.0.0.1 whatever the port.
    cluster.server = Some(format!("https://127.0.0.1:{}", proxy.port));
    (kubeconfig, context, proxy)
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn reconnect_resumes_the_watch_without_listing_again() {
    let namespace = unique("binnacle-it-reconnect");
    let config_maps = namespace_with_config_maps(&namespace, 1).await;
    let (kubeconfig, context, proxy) = proxied().await;
    let manager = manager(kubeconfig);
    let kind = config_maps_kind(&manager, &context).await;

    let mut view = manager
        .subscribe(&context, &kind, Some(&namespace))
        .await
        .unwrap();
    read_list(&mut view, 2).await;
    // Give the watch request time to reach the server before the cut.
    tokio::time::sleep(Duration::from_millis(500)).await;
    let before_cut = proxy.connections.load(Ordering::SeqCst);
    proxy.cut.notify_waiters();

    create_config_map(&config_maps, "after-cut").await;
    match next(&mut view).await {
        Update::Event(WatchEvent::Added(table)) => assert_eq!(name_of(&table), "after-cut"),
        other => panic!("expected the ConfigMap added during the cut, got {other:?}"),
    }
    assert!(
        proxy.connections.load(Ordering::SeqCst) > before_cut,
        "the watch reconnected"
    );

    drop(view);
    delete_namespace(&namespace).await;
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn event_churn_keeps_the_rows_within_the_cap() {
    let namespace = unique("binnacle-it-events");
    let config_maps = namespace_with_config_maps(&namespace, 0).await;
    let events = Api::<Event>::namespaced(config_maps.into_client(), &namespace);
    let (kubeconfig, context) = k3d();
    let manager = WatchManager::new(
        kubeconfig,
        Default::default(),
        WatchSettings {
            max_events: 3,
            ..Default::default()
        },
    );
    let kinds = manager.kinds(&context).await.unwrap();
    let kind = &kinds
        .iter()
        .find(|kind| kind.resource.group.is_empty() && kind.resource.kind == "Event")
        .expect("discovery lists the core events")
        .resource;
    let mut view = manager
        .subscribe(&context, kind, Some(&namespace))
        .await
        .unwrap();
    // The empty list first, so every event arrives as an added row.
    let mut store = TableStore::new("Event", Vec::new());
    match next(&mut view).await {
        page @ Update::Page(_) => store.apply_update(page).unwrap(),
        other => panic!("expected the list, got {other:?}"),
    }

    for i in 0..10 {
        let event: Event = serde_json::from_value(serde_json::json!({
            "metadata": { "name": format!("churn-{i}") },
            "involvedObject": { "apiVersion": "v1", "kind": "Pod", "namespace": namespace, "name": "churn" },
            "type": "Warning", "reason": "Churn", "message": format!("event {i}"), "count": 1,
            "source": { "component": "binnacle-it" },
            "firstTimestamp": format!("2026-01-01T00:00:{i:02}Z"),
            "lastTimestamp": format!("2026-01-01T00:00:{i:02}Z"),
        }))
        .unwrap();
        events.create(&PostParams::default(), &event).await.unwrap();
    }

    // The view's rows, fed as the app feeds them, pass the cap by one row at most: the watch sends an added row, then
    // the row that it evicts for it.
    let mut seen = 0;
    while seen < 10 || store.total() > 3 {
        let update = next(&mut view).await;
        if let Update::Event(WatchEvent::Added(_)) = update {
            seen += 1;
        }
        store.apply_update(update).unwrap();
        assert!(store.total() <= 4, "{} rows", store.total());
    }
    let window = store.window(0, 10, &mut Sent::default());
    let mut kept: Vec<_> = window
        .rows
        .unwrap()
        .iter()
        .map(|entry| match entry {
            Entry::Row(row) => row.name.clone(),
            Entry::Group { .. } => panic!("a flat list has no groups"),
        })
        .collect();
    kept.sort();
    assert_eq!(kept, ["churn-7", "churn-8", "churn-9"]);

    // The watch keeps no more either: a view that joins gets the capped rows.
    let mut joined = manager
        .subscribe(&context, kind, Some(&namespace))
        .await
        .unwrap();
    match next(&mut joined).await {
        Update::Page(table) => assert_eq!(table["rows"].as_array().unwrap().len(), 3),
        other => panic!("expected the rows so far, got {other:?}"),
    }

    drop((view, joined));
    delete_namespace(&namespace).await;
}

fn outage(update: Update) -> Outage {
    match update {
        Update::Failed(outage) => outage,
        other => panic!("expected an outage, got {other:?}"),
    }
}

/// The cluster goes away under a view: the rows stay, the view hears when the watch tries again, and the watch
/// resumes once the cluster is back. The fault is a proxy that closes every connection rather than `k3d cluster stop`:
/// the tests run in a container without the Docker socket, and stopping the cluster would fail the tests running beside.
#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn a_watch_keeps_its_rows_through_an_outage_and_resumes_after_it() {
    let namespace = unique("binnacle-it-outage");
    let config_maps = namespace_with_config_maps(&namespace, 1).await;
    let outcome = AssertUnwindSafe(through_an_outage(&namespace, &config_maps))
        .catch_unwind()
        .await;
    delete_namespace(&namespace).await;
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

async fn through_an_outage(namespace: &str, config_maps: &Api<ConfigMap>) {
    let (kubeconfig, context, proxy) = proxied().await;
    let manager = manager(kubeconfig);
    let kind = config_maps_kind(&manager, &context).await;
    let mut view = manager
        .subscribe(&context, &kind, Some(namespace))
        .await
        .unwrap();
    read_list(&mut view, 2).await;
    tokio::time::sleep(Duration::from_millis(500)).await;

    proxy.down.store(true, Ordering::SeqCst);
    proxy.cut.notify_waiters();
    let first = outage(next(&mut view).await);
    assert_eq!(first.attempt, 1);
    assert!(first.retry_at > first.since, "{first:?}");

    // A view that opens during the outage gets the rows as of the cut, then the outage.
    let mut late = manager
        .subscribe(&context, &kind, Some(namespace))
        .await
        .unwrap();
    assert_eq!(read_list(&mut late, 2).await, 1);
    assert_eq!(outage(next(&mut late).await).since, first.since);

    create_config_map(config_maps, "during-outage").await;
    // The third failure waits 4 s, which a retry cuts short.
    while outage(next(&mut view).await).attempt < 3 {}
    proxy.down.store(false, Ordering::SeqCst);
    let asked = Instant::now();
    manager.retry(&context);
    for subscription in [&mut view, &mut late] {
        loop {
            match next(subscription).await {
                Update::Failed(_) => continue,
                Update::Live => break,
                other => panic!("expected the watch back, got {other:?}"),
            }
        }
        match next(subscription).await {
            Update::Event(WatchEvent::Added(table)) => assert_eq!(name_of(&table), "during-outage"),
            other => panic!("expected the ConfigMap added during the outage, got {other:?}"),
        }
    }
    assert!(
        asked.elapsed() < Duration::from_secs(3),
        "{:?}",
        asked.elapsed()
    );
}

/// A cluster that accepts connections and never answers holds up none of the work on another cluster.
#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn a_cluster_that_never_answers_does_not_hold_up_another() {
    let namespace = unique("binnacle-it-hanging");
    namespace_with_config_maps(&namespace, 0).await;
    let outcome = AssertUnwindSafe(beside_a_hanging_cluster(&namespace))
        .catch_unwind()
        .await;
    delete_namespace(&namespace).await;
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

async fn beside_a_hanging_cluster(namespace: &str) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let held = tokio::spawn(async move {
        let mut held = Vec::new();
        loop {
            held.push(listener.accept().await.unwrap());
        }
    });
    let (mut kubeconfig, context) = k3d();
    let mut hanging = kubeconfig.clusters[0].clone();
    hanging.name = "hanging".into();
    hanging.cluster.as_mut().unwrap().server = Some(format!("https://127.0.0.1:{port}"));
    let mut hanging_context = kubeconfig.contexts[0].clone();
    hanging_context.name = "hanging".into();
    hanging_context.context.as_mut().unwrap().cluster = "hanging".into();
    kubeconfig.clusters.push(hanging);
    kubeconfig.contexts.push(hanging_context);
    let manager = manager(kubeconfig);

    let discovery = tokio::spawn({
        let manager = manager.clone();
        async move { manager.kinds("hanging").await.map(|_| ()) }
    });
    let probe = tokio::spawn({
        let manager = manager.clone();
        async move {
            binnacle_kube::snapshot::probe(&manager.client("hanging").await?)
                .await
                .map(|_| ())
        }
    });

    let start = Instant::now();
    let kind = config_maps_kind(&manager, &context).await;
    let mut view = manager
        .subscribe(&context, &kind, Some(namespace))
        .await
        .unwrap();
    read_list(&mut view, 1).await;
    assert!(
        start.elapsed() < Duration::from_secs(10),
        "{:?}",
        start.elapsed()
    );
    assert!(
        !discovery.is_finished() && !probe.is_finished(),
        "the hanging cluster answered"
    );
    discovery.abort();
    probe.abort();
    held.abort();
}
