//! Integration tests of the access reviews against the k3d cluster, as a read-only ServiceAccount; see tests/auth.rs
//! for how `make it` runs them.
use binnacle_kube::access::{Rules, can_i, list_allowed};
use binnacle_kube::{Kind, Kubeconfig, client};
use k8s_openapi::api::apps::v1::Deployment;
use k8s_openapi::api::authentication::v1::TokenRequest;
use k8s_openapi::api::core::v1::{Namespace, Pod, Secret, ServiceAccount};
use k8s_openapi::api::rbac::v1::{PolicyRule, Role, RoleBinding, RoleRef, Subject};
use kube::api::{Api, ApiResource, PostParams};
use kube::config::AuthInfo;
use kube::core::ObjectMeta;
use serde::Serialize;
use serde::de::DeserializeOwned;

/// The namespace where the ServiceAccount may read pods and nothing else.
const NAMESPACE: &str = "binnacle-it-access";
const ACCOUNT: &str = "binnacle-it-readonly";

fn meta(name: &str) -> ObjectMeta {
    ObjectMeta {
        name: Some(name.into()),
        ..Default::default()
    }
}

/// Creates `object`, or keeps the one an earlier run left.
async fn create<K>(api: Api<K>, object: K)
where
    K: Clone + std::fmt::Debug + Serialize + DeserializeOwned,
{
    match api.create(&PostParams::default(), &object).await {
        Err(kube::Error::Api(status)) if status.code == 409 => {}
        created => {
            created.unwrap();
        }
    }
}

/// A client of the ServiceAccount, which may get, list and watch pods in NAMESPACE only. The admin user of the k3d
/// kubeconfig creates the namespace, the account, its Role and RoleBinding.
async fn read_only_client() -> kube::Client {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let mut kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    let admin = client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap();

    create(
        Api::<Namespace>::all(admin.clone()),
        Namespace {
            metadata: meta(NAMESPACE),
            ..Default::default()
        },
    )
    .await;
    let accounts = Api::<ServiceAccount>::namespaced(admin.clone(), NAMESPACE);
    create(
        accounts.clone(),
        ServiceAccount {
            metadata: meta(ACCOUNT),
            ..Default::default()
        },
    )
    .await;
    create(
        Api::<Role>::namespaced(admin.clone(), NAMESPACE),
        Role {
            metadata: meta(ACCOUNT),
            rules: Some(vec![PolicyRule {
                api_groups: Some(vec!["".into()]),
                resources: Some(vec!["pods".into()]),
                verbs: vec!["get".into(), "list".into(), "watch".into()],
                ..Default::default()
            }]),
        },
    )
    .await;
    create(
        Api::<RoleBinding>::namespaced(admin, NAMESPACE),
        RoleBinding {
            metadata: meta(ACCOUNT),
            role_ref: RoleRef {
                api_group: "rbac.authorization.k8s.io".into(),
                kind: "Role".into(),
                name: ACCOUNT.into(),
            },
            subjects: Some(vec![Subject {
                kind: "ServiceAccount".into(),
                name: ACCOUNT.into(),
                namespace: Some(NAMESPACE.into()),
                ..Default::default()
            }]),
        },
    )
    .await;

    let token = accounts
        .create_token_request(ACCOUNT, &PostParams::default(), &TokenRequest::default())
        .await
        .unwrap()
        .status
        .unwrap()
        .token;
    let user = kubeconfig.contexts[0]
        .context
        .as_ref()
        .unwrap()
        .user
        .clone()
        .unwrap();
    let named = kubeconfig
        .auth_infos
        .iter_mut()
        .find(|named| named.name == user)
        .unwrap();
    named.auth_info = Some(AuthInfo {
        token: Some(token.into()),
        ..Default::default()
    });
    client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap()
}

fn kind<K: kube::Resource<DynamicType = ()>>() -> Kind {
    Kind {
        resource: ApiResource::erase::<K>(&()),
        namespaced: true,
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn the_rules_review_of_a_namespace_locks_the_kinds_its_roles_do_not_grant() {
    let client = read_only_client().await;
    let kinds = [kind::<Pod>(), kind::<Secret>(), kind::<Deployment>()];

    assert_eq!(
        list_allowed(&client, NAMESPACE, &kinds).await.unwrap(),
        [true, false, false]
    );
    assert_eq!(
        list_allowed(&client, "default", &kinds).await.unwrap(),
        [false, false, false],
        "the Role grants nothing outside its namespace"
    );
    let rules = Rules::review(&client, NAMESPACE).await.unwrap();
    assert!(rules.allows("watch", "", "pods"));
    assert!(!rules.allows("delete", "", "pods"));
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn the_access_review_of_an_action_denies_a_write_and_allows_a_read() {
    let client = read_only_client().await;
    let pods = kind::<Pod>();

    let delete = can_i(&client, "delete", &pods, "", NAMESPACE, "any")
        .await
        .unwrap();
    assert!(!delete.allowed, "{delete:?}");
    assert!(
        can_i(&client, "get", &pods, "", NAMESPACE, "any")
            .await
            .unwrap()
            .allowed
    );
    assert!(
        !can_i(
            &client,
            "update",
            &kind::<Deployment>(),
            "",
            NAMESPACE,
            "any"
        )
        .await
        .unwrap()
        .allowed
    );
    // The Role reads pods, but a shell in one is the exec subresource, which it does not grant.
    assert!(
        !can_i(&client, "create", &pods, "exec", NAMESPACE, "any")
            .await
            .unwrap()
            .allowed
    );
    assert!(
        !can_i(&client, "get", &pods, "", "default", "any")
            .await
            .unwrap()
            .allowed
    );
}
