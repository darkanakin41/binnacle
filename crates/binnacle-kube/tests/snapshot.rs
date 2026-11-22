//! Integration tests of the Home snapshot against the k3d cluster; see tests/auth.rs for how `make it` runs them.
use binnacle_kube::snapshot::{probe, snapshot};
use binnacle_kube::{Kubeconfig, client};

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn takes_a_snapshot_of_the_k3d_cluster() {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    let client = client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap();

    let snapshot = snapshot(&client).await.unwrap();
    assert_eq!(snapshot.probe.distribution, "k3s");
    assert_eq!((snapshot.probe.nodes_ready, snapshot.probe.nodes), (1, 1));
    // default, kube-system, kube-public and kube-node-lease at least, and k3s runs coredns in kube-system.
    assert!(snapshot.namespaces >= 4, "{snapshot:?}");
    assert!(snapshot.pods >= 1, "{snapshot:?}");
    assert!(snapshot.metrics_api, "k3s ships metrics-server");
    assert!(snapshot.argo_cd, "make it installs the Argo CD CRDs");
    // The checked kinds list as Tables without their objects; the one node is Ready.
    assert!(!snapshot.problems.contains_key("/Node"), "{snapshot:?}");
    assert_eq!(
        probe(&client).await.unwrap().version,
        snapshot.probe.version
    );
}
