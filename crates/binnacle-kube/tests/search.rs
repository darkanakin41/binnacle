//! Integration tests of the palette search against the k3d cluster; see tests/auth.rs for how `make it` runs them.
use binnacle_kube::{Kubeconfig, WatchManager, search};

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn finds_pods_by_part_of_their_name_in_every_namespace_or_one() {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    let manager = WatchManager::new(kubeconfig, Default::default(), Default::default());
    let client = manager.client(&context).await.unwrap();
    let kinds = manager.kinds(&context).await.unwrap();
    let pods: Vec<_> = kinds
        .iter()
        .filter(|kind| kind.resource.kind == "Pod")
        .cloned()
        .collect();

    let found = search::find(&client, &pods, None, "COREDNS", 50)
        .await
        .unwrap();
    assert!(!found.is_empty(), "k3s runs CoreDNS");
    assert!(found.iter().all(|pod| pod.kind == "Pod"
        && pod.namespace == "kube-system"
        && pod.name.starts_with("coredns")));

    let elsewhere = search::find(&client, &pods, Some("default"), "coredns", 50)
        .await
        .unwrap();
    assert_eq!(elsewhere, []);
}
