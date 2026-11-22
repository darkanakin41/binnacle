//! Integration test of the Argo CD Application lookup against the k3d cluster; see tests/auth.rs for how `make it` runs
//! it. It installs a minimal Application CRD when the cluster has none, and removes what it created, even on a panic.
use std::panic::AssertUnwindSafe;
use std::time::Duration;

use binnacle_kube::detail::{ArgoApplication, argo_application};
use binnacle_kube::{Kubeconfig, client};
use futures::FutureExt;
use k8s_openapi::api::core::v1::Namespace;
use k8s_openapi::apiextensions_apiserver::pkg::apis::apiextensions::v1::CustomResourceDefinition;
use kube::Client;
use kube::api::{Api, DeleteParams, DynamicObject, PostParams};
use kube::core::ApiResource;
use serde_json::json;

const CRD: &str = "applications.argoproj.io";

async fn k3d() -> Client {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap()
}

/// Whether it created the CRD, which then goes when the test ends.
async fn application_crd(client: &Client) -> bool {
    let crds = Api::<CustomResourceDefinition>::all(client.clone());
    if crds.get_opt(CRD).await.unwrap().is_some() {
        return false;
    }
    let crd = serde_json::from_value(json!({
        "metadata": { "name": CRD },
        "spec": {
            "group": "argoproj.io",
            "scope": "Namespaced",
            "names": { "kind": "Application", "plural": "applications", "singular": "application" },
            "versions": [{
                "name": "v1alpha1", "served": true, "storage": true,
                "schema": { "openAPIV3Schema": { "type": "object", "x-kubernetes-preserve-unknown-fields": true } },
            }],
        },
    }))
    .unwrap();
    crds.create(&PostParams::default(), &crd).await.unwrap();
    for _ in 0..120 {
        let established = crds.get(CRD).await.unwrap().status.is_some_and(|status| {
            status
                .conditions
                .unwrap_or_default()
                .iter()
                .any(|condition| condition.type_ == "Established" && condition.status == "True")
        });
        if established {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    panic!("the Application CRD is established within 60 s");
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn reads_the_sync_policy_of_the_application_a_tracking_id_names() {
    let client = k3d().await;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let ns = format!("binnacle-it-argo-{}", now.unwrap().as_millis());
    let created = application_crd(&client).await;
    let namespaces = Api::<Namespace>::all(client.clone());
    namespaces
        .create(
            &PostParams::default(),
            &serde_json::from_value(json!({ "metadata": { "name": ns } })).unwrap(),
        )
        .await
        .unwrap();

    let run = AssertUnwindSafe(async {
        let resource = ApiResource {
            group: "argoproj.io".into(),
            version: "v1alpha1".into(),
            api_version: "argoproj.io/v1alpha1".into(),
            kind: "Application".into(),
            plural: "applications".into(),
        };
        let apps = Api::<DynamicObject>::namespaced_with(client.clone(), &ns, &resource);
        let app = |name: &str, sync_policy| {
            serde_json::from_value::<DynamicObject>(json!({
                "apiVersion": "argoproj.io/v1alpha1", "kind": "Application",
                "metadata": { "name": name },
                "spec": { "syncPolicy": sync_policy },
            }))
            .unwrap()
        };
        let post = PostParams::default();
        apps.create(
            &post,
            &app("healing", json!({ "automated": { "selfHeal": true } })),
        )
        .await
        .unwrap();
        apps.create(&post, &app("manual", json!({}))).await.unwrap();
        apps.create(
            &post,
            &app(
                "turned-off",
                json!({ "automated": { "enabled": false, "selfHeal": true } }),
            ),
        )
        .await
        .unwrap();

        let expected = |name: &str, automated, self_heal| {
            Some(ArgoApplication {
                namespace: ns.clone(),
                name: name.into(),
                automated,
                self_heal,
            })
        };
        assert_eq!(
            argo_application(&client, &format!("{ns}_healing")).await,
            expected("healing", true, true)
        );
        // Without a namespace in the tracking id, the lookup searches every namespace.
        assert_eq!(
            argo_application(&client, "healing").await,
            expected("healing", true, true)
        );
        assert_eq!(
            argo_application(&client, &format!("{ns}_manual")).await,
            expected("manual", false, false)
        );
        assert_eq!(
            argo_application(&client, &format!("{ns}_turned-off")).await,
            expected("turned-off", false, false)
        );
        assert_eq!(
            argo_application(&client, &format!("{ns}_missing")).await,
            None
        );
    })
    .catch_unwind()
    .await;

    namespaces
        .delete(&ns, &DeleteParams::default())
        .await
        .unwrap();
    if created {
        Api::<CustomResourceDefinition>::all(client.clone())
            .delete(CRD, &DeleteParams::default())
            .await
            .unwrap();
    }
    if let Err(panic) = run {
        std::panic::resume_unwind(panic);
    }
}
