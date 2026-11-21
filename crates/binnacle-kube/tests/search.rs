//! Integration tests of the palette search against the k3d cluster; see tests/auth.rs for how `make it` runs them.
use binnacle_kube::{Kind, Kubeconfig, WatchManager, client, search};
use k8s_openapi::api::authentication::v1::TokenRequest;
use k8s_openapi::api::core::v1::ServiceAccount;
use kube::api::{Api, PostParams};
use kube::config::AuthInfo;

fn k3d() -> (Kubeconfig, String) {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    (kubeconfig, context)
}

async fn pods(manager: &WatchManager, context: &str) -> Vec<Kind> {
    let kinds = manager.kinds(context).await.unwrap();
    kinds
        .iter()
        .filter(|kind| kind.resource.kind == "Pod")
        .cloned()
        .collect()
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn finds_pods_by_part_of_their_name_in_every_namespace_or_one() {
    let (kubeconfig, context) = k3d();
    let manager = WatchManager::new(kubeconfig, Default::default(), Default::default());
    let client = manager.client(&context).await.unwrap();
    let pods = pods(&manager, &context).await;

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
    assert_eq!(manager.open_watches(), 0);
}

/// A ServiceAccount with no role binding may not list pods, so the search skips them instead of failing.
#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn skips_the_kinds_rbac_denies() {
    const ACCOUNT: &str = "binnacle-it-search";
    let (mut kubeconfig, context) = k3d();
    let accounts = Api::<ServiceAccount>::namespaced(
        client(&kubeconfig, &context, &Default::default())
            .await
            .unwrap(),
        "default",
    );
    let mut account = ServiceAccount::default();
    account.metadata.name = Some(ACCOUNT.into());
    if let Err(error) = accounts.create(&PostParams::default(), &account).await {
        assert!(
            matches!(&error, kube::Error::Api(status) if status.code == 409),
            "{error}"
        );
    }
    let token = accounts
        .create_token_request(ACCOUNT, &PostParams::default(), &TokenRequest::default())
        .await
        .unwrap()
        .status
        .unwrap()
        .token;
    for named in &mut kubeconfig.auth_infos {
        named.auth_info = Some(AuthInfo {
            token: Some(token.clone().into()),
            ..Default::default()
        });
    }
    let manager = WatchManager::new(kubeconfig, Default::default(), Default::default());
    let client = manager.client(&context).await.unwrap();
    let pods = pods(&manager, &context).await;

    let found = search::find(&client, &pods, None, "coredns", 50)
        .await
        .unwrap();
    assert_eq!(found, []);
}
