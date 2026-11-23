//! Integration test of impersonation against the k3d cluster; see tests/auth.rs for how `make it` runs it. The admin
//! user of the k3d kubeconfig may impersonate anyone.
use std::time::Duration;

use binnacle_kube::{
    ConnectError, Impersonation, Kubeconfig, Update, WatchManager, WatchSettings, client,
};
use k8s_openapi::api::authentication::v1::TokenRequest;
use k8s_openapi::api::core::v1::{Namespace, Pod, Secret, ServiceAccount};
use k8s_openapi::api::rbac::v1::{PolicyRule, Role, RoleBinding, RoleRef, Subject};
use kube::api::{Api, ApiResource, PostParams};
use kube::config::AuthInfo;
use kube::core::ObjectMeta;
use serde::Serialize;
use serde::de::DeserializeOwned;

const NAMESPACE: &str = "binnacle-it-impersonation";
const ACCOUNT: &str = "binnacle-it-pod-reader";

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

/// The k3d kubeconfig and its context, with a ServiceAccount that may list pods, and not Secrets, in NAMESPACE.
async fn pod_reader() -> (Kubeconfig, String) {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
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
    create(
        Api::<ServiceAccount>::namespaced(admin.clone(), NAMESPACE),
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
    (kubeconfig, context)
}

/// The first update of a fresh watch: a page of rows, or why it failed.
async fn first(manager: &WatchManager, context: &str, resource: &ApiResource) -> Update {
    let mut watch = manager
        .subscribe(context, resource, Some(NAMESPACE))
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(30), watch.updates.recv())
        .await
        .expect("the watch answered")
        .unwrap()
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn an_impersonated_service_account_is_refused_the_secrets_it_may_not_list() {
    let (kubeconfig, context) = pod_reader().await;
    let manager = WatchManager::new(kubeconfig, Default::default(), WatchSettings::default());
    let secrets = ApiResource::erase::<Secret>(&());
    let user = format!("system:serviceaccount:{NAMESPACE}:{ACCOUNT}");

    assert!(
        matches!(first(&manager, &context, &secrets).await, Update::Page(_)),
        "the context identity lists Secrets"
    );
    assert!(!manager.identity(&context).await.unwrap().impersonated);

    let identity = manager
        .impersonate(
            &context,
            Some(Impersonation {
                user: user.clone(),
                groups: Vec::new(),
            }),
        )
        .await
        .unwrap();
    assert_eq!(
        (identity.user.as_str(), identity.impersonated),
        (user.as_str(), true)
    );
    assert!(
        identity
            .groups
            .contains(&"system:serviceaccounts".to_string()),
        "{identity:?}"
    );

    match first(&manager, &context, &secrets).await {
        Update::Failed(outage) => {
            let ConnectError::Failed { message } = outage.error else {
                panic!("{outage:?}");
            };
            assert!(message.contains("forbidden"), "{message}");
        }
        other => panic!("listed Secrets as the service account: {other:?}"),
    }
    assert!(
        matches!(
            first(&manager, &context, &ApiResource::erase::<Pod>(&())).await,
            Update::Page(_)
        ),
        "the service account lists pods"
    );

    let back = manager.impersonate(&context, None).await.unwrap();
    assert!(!back.impersonated, "{back:?}");
    assert!(matches!(
        first(&manager, &context, &secrets).await,
        Update::Page(_)
    ));
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn a_refused_impersonation_keeps_the_context_identity() {
    let (mut kubeconfig, context) = pod_reader().await;
    // The kubeconfig signs in as the service account, which has no impersonate right.
    let admin = client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap();
    let token = Api::<ServiceAccount>::namespaced(admin, NAMESPACE)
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
    kubeconfig
        .auth_infos
        .iter_mut()
        .find(|named| named.name == user)
        .unwrap()
        .auth_info = Some(AuthInfo {
        token: Some(token.into()),
        ..Default::default()
    });
    let manager = WatchManager::new(kubeconfig, Default::default(), WatchSettings::default());

    let refused = manager
        .impersonate(
            &context,
            Some(Impersonation {
                user: "jane".into(),
                groups: Vec::new(),
            }),
        )
        .await;
    assert!(refused.is_err(), "{refused:?}");
    let identity = manager.identity(&context).await.unwrap();
    assert!(
        identity.user.ends_with(ACCOUNT) && !identity.impersonated,
        "{identity:?}"
    );
}
