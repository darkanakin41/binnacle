//! Integration tests of the CPU and Memory list columns against the k3d cluster, whose k3s runs metrics-server; see
//! tests/auth.rs for how `make it` runs them. They only read the server node and the CoreDNS pod k3s ships.
use std::time::Duration;

use binnacle_kube::list_metrics::{self, Usage};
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

/// Lists every second for 120 s until `key` has a use, as metrics-server needs a few scrapes after the cluster starts.
async fn listed(client: &Client, nodes: bool, key: &str) -> Usage {
    let mut last = None;
    for _ in 0..120 {
        match list_metrics::list(client, nodes, None).await {
            Ok(usage) if usage.contains_key(key) => return usage,
            other => last = Some(other),
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    panic!("no use of {key} within 120 s: {last:?}");
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn one_list_gives_the_use_of_every_pod_of_a_namespace_or_of_the_cluster_and_of_every_node() {
    let client = admin().await;
    let pod = Api::<Pod>::namespaced(client.clone(), "kube-system")
        .list(&ListParams::default().labels("k8s-app=kube-dns"))
        .await
        .unwrap()
        .items
        .remove(0);
    let node = pod.spec.as_ref().unwrap().node_name.clone().unwrap();

    let pods = listed(&client, false, &format!("kube-system/{}", pod.name_any())).await;
    assert!(pods[&format!("kube-system/{}", pod.name_any())].memory > 0.0);
    let namespaced = list_metrics::list(&client, false, Some("kube-system"))
        .await
        .unwrap();
    assert!(namespaced.contains_key(&format!("kube-system/{}", pod.name_any())));
    assert!(namespaced.keys().all(|key| key.starts_with("kube-system/")));
    let nodes = listed(&client, true, &format!("/{node}")).await;
    assert!(nodes[&format!("/{node}")].cpu > 0.0);
}
