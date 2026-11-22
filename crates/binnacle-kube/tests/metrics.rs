//! Integration tests of the live metrics against the k3d cluster, whose k3s runs metrics-server; see tests/auth.rs for
//! how `make it` runs them. They only read the server node and the CoreDNS pod k3s ships.
use std::time::Duration;

use binnacle_kube::metrics::{self, Metrics, Source};
use binnacle_kube::{Kubeconfig, client};
use k8s_openapi::api::core::v1::Pod;
use kube::Client;
use kube::api::{Api, ListParams, ResourceExt};

async fn admin() -> Client {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap()
}

/// The CoreDNS pod and its node.
async fn coredns(client: &Client) -> (String, String) {
    let pod = Api::<Pod>::namespaced(client.clone(), "kube-system")
        .list(&ListParams::default().labels("k8s-app=kube-dns"))
        .await
        .unwrap()
        .items
        .remove(0);
    let node = pod.spec.as_ref().unwrap().node_name.clone().unwrap();
    (pod.name_any(), node)
}

/// Asks every second for 120 s, as metrics-server and the kubelet need a few scrapes after the cluster starts.
async fn sampled<F: AsyncFnMut() -> Result<Metrics, binnacle_kube::ConnectError>>(
    mut read: F,
) -> Metrics {
    let mut last = None;
    for _ in 0..120 {
        match read().await {
            Ok(metrics) => return metrics,
            Err(error) => last = Some(error),
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    panic!("no sample within 120 s: {last:?}");
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn the_metrics_api_gives_the_use_of_a_node_and_of_the_containers_of_a_pod() {
    let client = admin().await;
    let (pod, node) = coredns(&client).await;

    let of_node = sampled(async || metrics::node(&client, &node).await).await;
    assert_eq!(of_node.source, Source::MetricsApi);
    let usage = of_node.usage.unwrap();
    assert!(
        !usage.cpu.is_empty() && !usage.memory.is_empty(),
        "{usage:?}"
    );

    let of_pod = sampled(async || metrics::pod(&client, "kube-system", &pod, &node).await).await;
    assert_eq!(of_pod.source, Source::MetricsApi);
    assert_eq!(of_pod.usage, None);
    assert_eq!(of_pod.containers[0].name, "coredns");
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn the_kubelet_stats_summary_gives_the_same_without_the_metrics_api() {
    let client = admin().await;
    let (pod, node) = coredns(&client).await;
    let of_node = sampled(async || metrics::from_kubelet(&client, &node, None).await).await;
    assert_eq!(of_node.source, Source::Kubelet);
    let usage = of_node.usage.unwrap();
    assert!(usage.cpu.ends_with('n'), "{usage:?}");
    assert!(usage.memory.parse::<u64>().unwrap() > 0);

    let of_pod =
        sampled(async || metrics::from_kubelet(&client, &node, Some(("kube-system", &pod))).await)
            .await;
    assert_eq!(of_pod.containers[0].name, "coredns");
    assert!(
        metrics::from_kubelet(&client, &node, Some(("kube-system", "no-such-pod")))
            .await
            .is_err()
    );
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn the_kubelet_config_gives_the_eviction_thresholds() {
    let client = admin().await;
    let (_, node) = coredns(&client).await;
    let thresholds = metrics::eviction(&client, &node).await.unwrap();
    assert!(
        thresholds.contains_key("nodefs.available"),
        "{thresholds:?}"
    );
}
