//! Integration tests of the palette search against the k3d cluster; see tests/auth.rs for how `make it` runs them.
use binnacle_kube::{Kind, Kubeconfig, WatchManager, client, search};
use k8s_openapi::api::authentication::v1::TokenRequest;
use k8s_openapi::api::core::v1::ServiceAccount;
use k8s_openapi::api::rbac::v1::{PolicyRule, Role, RoleBinding, RoleRef, Subject};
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

/// Creates `object`, or keeps the one an earlier run left.
async fn create<K>(api: &Api<K>, object: &K)
where
    K: Clone + std::fmt::Debug + serde::de::DeserializeOwned + serde::Serialize,
{
    if let Err(error) = api.create(&PostParams::default(), object).await {
        assert!(
            matches!(&error, kube::Error::Api(status) if status.code == 409),
            "{error}"
        );
    }
}

/// A WatchManager signed in as the ServiceAccount `name` of the default namespace, which it creates if needed, and
/// the context. With `pods_role`, a Role lets the account list the pods of the default namespace only.
async fn service_account(name: &str, pods_role: bool) -> (WatchManager, String) {
    let (mut kubeconfig, context) = k3d();
    let admin = client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap();
    let accounts = Api::<ServiceAccount>::namespaced(admin.clone(), "default");
    let mut account = ServiceAccount::default();
    account.metadata.name = Some(name.into());
    create(&accounts, &account).await;
    if pods_role {
        let mut role = Role::default();
        role.metadata.name = Some(name.into());
        role.rules = Some(vec![PolicyRule {
            api_groups: Some(vec![String::new()]),
            resources: Some(vec!["pods".into()]),
            verbs: vec!["list".into()],
            ..Default::default()
        }]);
        create(&Api::<Role>::namespaced(admin.clone(), "default"), &role).await;
        let mut binding = RoleBinding::default();
        binding.metadata.name = Some(name.into());
        binding.role_ref = RoleRef {
            api_group: "rbac.authorization.k8s.io".into(),
            kind: "Role".into(),
            name: name.into(),
        };
        binding.subjects = Some(vec![Subject {
            kind: "ServiceAccount".into(),
            name: name.into(),
            namespace: Some("default".into()),
            ..Default::default()
        }]);
        create(&Api::<RoleBinding>::namespaced(admin, "default"), &binding).await;
    }
    let token = accounts
        .create_token_request(name, &PostParams::default(), &TokenRequest::default())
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
    (manager, context)
}

/// A user who may not list pods anywhere, or only in the default namespace, gets no pods outside it instead of an
/// error.
#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn skips_the_kinds_the_user_cannot_list() {
    for (account, pods_role) in [
        ("binnacle-it-search", false),
        ("binnacle-it-search-ns", true),
    ] {
        let (manager, context) = service_account(account, pods_role).await;
        let client = manager.client(&context).await.unwrap();
        let pods = pods(&manager, &context).await;

        let found = search::find(&client, &pods, None, "coredns", 50).await;
        assert_eq!(found, Ok(vec![]), "{account}");
    }
}
