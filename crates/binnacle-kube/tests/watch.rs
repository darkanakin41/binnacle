//! Integration tests of the watch manager against the k3d cluster; see tests/auth.rs for how `make it` runs them.
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use binnacle_kube::{Kubeconfig, Subscription, Update, WatchManager, WatchSettings, client};
use k8s_openapi::api::core::v1::{ConfigMap, Namespace};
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

/// A TCP proxy to the API server whose open connections the test can cut.
struct Proxy {
    port: u16,
    cut: Arc<Notify>,
    connections: Arc<AtomicUsize>,
}

async fn proxy(upstream: String) -> Proxy {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let cut = Arc::new(Notify::new());
    let connections = Arc::new(AtomicUsize::new(0));
    let (accept_cut, accepted) = (cut.clone(), connections.clone());
    tokio::spawn(async move {
        loop {
            let (mut inbound, _) = listener.accept().await.unwrap();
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
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn reconnect_resumes_the_watch_without_listing_again() {
    let namespace = unique("binnacle-it-reconnect");
    let config_maps = namespace_with_config_maps(&namespace, 1).await;
    let (mut kubeconfig, context) = k3d();
    let cluster = kubeconfig.clusters[0].cluster.as_mut().unwrap();
    let server = cluster.server.take().unwrap();
    let upstream = server.trim_start_matches("https://").to_owned();
    let proxy = proxy(upstream.clone()).await;
    // The API server certificate names 127.0.0.1 whatever the port.
    cluster.server = Some(format!("https://127.0.0.1:{}", proxy.port));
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
