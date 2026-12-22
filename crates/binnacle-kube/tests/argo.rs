//! Integration tests of the Argo CD Applications against the k3d cluster, which `make it` installs the Argo CD CRDs on;
//! see tests/auth.rs for how it runs them. The lookup test installs a minimal Application CRD when the cluster has none,
//! and removes what it created, even on a panic.
use std::collections::HashMap;
use std::panic::AssertUnwindSafe;
use std::time::Duration;

use binnacle_kube::detail::{self, ArgoApplication, argo_application};
use binnacle_kube::store::{Entry, Filter, Sent, Sort, TableStore};
use binnacle_kube::{Kind, Kubeconfig, Update, WatchManager, WatchSettings, argo, client};
use futures::FutureExt;
use k8s_openapi::api::core::v1::{Namespace, ServiceAccount};
use k8s_openapi::apiextensions_apiserver::pkg::apis::apiextensions::v1::CustomResourceDefinition;
use kube::Client;
use kube::api::{Api, DeleteParams, DynamicObject, ListParams, PostParams, ResourceExt};
use kube::core::ApiResource;
use serde_json::{Value, json};

/// Labels the namespaces of the list test, and of the Refresh and Sync test, so that any run removes what a failed one
/// left. Each its own, as the tests run in parallel.
const FAKES: &str = "binnacle.dev/it=argo";
const ACTED_ON: &str = "binnacle.dev/it=argo-actions";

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
                "spec": { "project": "default", "destination": {}, "syncPolicy": sync_policy },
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
                source: None,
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

async fn remove_fakes(client: &Client, label: &str) {
    let namespaces = Api::<Namespace>::all(client.clone());
    for namespace in namespaces
        .list(&ListParams::default().labels(label))
        .await
        .unwrap()
    {
        if namespace.metadata.deletion_timestamp.is_none() {
            namespaces
                .delete(&namespace.name_any(), &DeleteParams::default())
                .await
                .unwrap();
        }
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster with the Argo CD CRDs; run make it"]
async fn lists_applications_unhealthy_then_out_of_sync_first() {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    let client = k3d().await;
    remove_fakes(&client, FAKES).await;
    let outcome = AssertUnwindSafe(list(client.clone(), kubeconfig, context))
        .catch_unwind()
        .await;
    remove_fakes(&client, FAKES).await;
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

async fn list(client: Client, kubeconfig: Kubeconfig, context: String) {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let ns = format!("binnacle-it-argo-list-{}", now.unwrap().as_millis());
    let namespace = serde_json::from_value(
        json!({ "metadata": { "name": ns, "labels": { "binnacle.dev/it": "argo" } } }),
    )
    .unwrap();
    Api::<Namespace>::all(client.clone())
        .create(&PostParams::default(), &namespace)
        .await
        .unwrap();
    let accounts = Api::<ServiceAccount>::namespaced(client.clone(), &ns);
    for _ in 0..120 {
        if accounts.get_opt("default").await.unwrap().is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }

    // The Argo CD controller reconciles only `argocd`, and the CRD has no status subresource: the status created here stays.
    let apps = Api::<DynamicObject>::namespaced_with(client.clone(), &ns, &argo::application());
    let app = |name: &str, health: &str, sync: &str, automated: Value| {
        serde_json::from_value::<DynamicObject>(json!({
            "apiVersion": "argoproj.io/v1alpha1", "kind": "Application",
            "metadata": { "name": name },
            "spec": {
                "project": "default",
                "source": { "repoURL": "https://git.binnacle.dev/apps.git", "targetRevision": "main" },
                "destination": { "name": "in-cluster", "namespace": name },
                "syncPolicy": { "automated": automated },
            },
            "status": {
                "health": { "status": health },
                "sync": { "status": sync, "revision": "9c41b2e0d3f81a92b9e40cf15c7d30e6a2b891c4" },
            },
        }))
        .unwrap()
    };
    let post = PostParams::default();
    for (name, health, sync, automated) in [
        ("api", "Healthy", "Synced", json!({ "selfHeal": true })),
        ("docs", "Healthy", "OutOfSync", json!({})),
        ("web", "Degraded", "Synced", Value::Null),
    ] {
        apps.create(&post, &app(name, health, sync, automated))
            .await
            .unwrap();
    }

    let manager = WatchManager::new(kubeconfig, HashMap::new(), WatchSettings::default());
    let mut view = manager
        .subscribe(&context, &argo::application(), Some(&ns))
        .await
        .unwrap();
    let page = loop {
        match tokio::time::timeout(Duration::from_secs(30), view.updates.recv()).await {
            Ok(Some(Update::Page(page))) => break page,
            Ok(Some(_)) => {}
            other => panic!("expected a page, got {other:?}"),
        }
    };
    let mut store = TableStore::new("Application", Vec::new());
    store.apply_update(Update::Page(page));
    // The lists' default sort.
    let status = Sort {
        column: "Status".into(),
        descending: false,
    };
    store.set_query(status, Filter::default()).unwrap();
    let window = store.window(0, 10, &mut Sent::default());
    let rows: Vec<_> = window
        .rows
        .unwrap()
        .into_iter()
        .map(|entry| match entry {
            Entry::Row(row) => (row.name.clone(), row.cells.clone()),
            Entry::Group { .. } => panic!("an ungrouped list"),
        })
        .collect();
    let at = |name: &str| {
        window
            .columns
            .unwrap()
            .iter()
            .position(|column| column.name == name)
            .unwrap()
    };
    let names: Vec<_> = rows.iter().map(|(name, _)| name.as_str()).collect();
    assert_eq!(names, ["web", "docs", "api"]);
    let column = |name: &str| -> Vec<Value> {
        rows.iter()
            .map(|(_, cells)| cells[at(name)].clone())
            .collect()
    };
    assert_eq!(column(argo::SYNC), ["Synced", "OutOfSync", "Synced"]);
    assert_eq!(
        column("Destination"),
        ["in-cluster / web", "in-cluster / docs", "in-cluster / api"]
    );
    assert_eq!(column("Revision"), ["9c41b2e main"; 3]);
    assert_eq!(column("Sync policy"), ["Manual", "Auto", "Auto, self-heal"]);

    // The detail reads the CRD's own columns, and evaluates the same health.
    let kind = Kind {
        resource: argo::application(),
        namespaced: true,
    };
    let health = |name: &'static str| {
        let (client, kind, ns) = (client.clone(), &kind, &ns);
        async move {
            detail::read(&client, kind, ns, name, &[])
                .await
                .unwrap()
                .health
        }
    };
    assert!(health("web").await.problem);
    assert!(!health("docs").await.problem);
}

#[tokio::test]
#[ignore = "needs the k3d cluster with the Argo CD CRDs; run make it"]
async fn refreshes_and_syncs_an_application() {
    let client = k3d().await;
    remove_fakes(&client, ACTED_ON).await;
    let outcome = AssertUnwindSafe(refresh_and_sync(client.clone()))
        .catch_unwind()
        .await;
    remove_fakes(&client, ACTED_ON).await;
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

async fn refresh_and_sync(client: Client) {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let ns = format!("binnacle-it-argo-actions-{}", now.unwrap().as_millis());
    let (key, value) = ACTED_ON.split_once('=').unwrap();
    let namespace =
        serde_json::from_value(json!({ "metadata": { "name": ns, "labels": { key: value } } }))
            .unwrap();
    Api::<Namespace>::all(client.clone())
        .create(&PostParams::default(), &namespace)
        .await
        .unwrap();
    let accounts = Api::<ServiceAccount>::namespaced(client.clone(), &ns);
    for _ in 0..120 {
        if accounts.get_opt("default").await.unwrap().is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }

    // No controller runs, so what Refresh and Sync write stays for the test to read.
    let apps = Api::<DynamicObject>::namespaced_with(client.clone(), &ns, &argo::application());
    let app = serde_json::from_value::<DynamicObject>(json!({
        "apiVersion": "argoproj.io/v1alpha1", "kind": "Application",
        "metadata": { "name": "docs" },
        "spec": {
            "project": "default",
            "source": { "repoURL": "https://git.binnacle.dev/apps.git", "path": "docs", "targetRevision": "main" },
            "destination": { "name": "in-cluster", "namespace": "docs" },
        },
        "status": {
            "health": { "status": "Healthy" },
            "sync": { "status": "OutOfSync" },
            "operationState": {
                "operation": { "sync": {} }, "phase": "Succeeded",
                "startedAt": "2026-11-19T12:00:00Z", "finishedAt": "2026-11-19T12:00:05Z",
            },
        },
    }))
    .unwrap();
    apps.create(&PostParams::default(), &app).await.unwrap();

    argo::refresh(&client, &ns, "docs").await.unwrap();
    let refreshed = apps.get("docs").await.unwrap();
    assert_eq!(
        refreshed
            .annotations()
            .get("argocd.argoproj.io/refresh")
            .map(String::as_str),
        Some("normal")
    );

    argo::sync(&client, &ns, "docs").await.unwrap();
    let synced = apps.get("docs").await.unwrap();
    assert_eq!(
        synced.data["operation"],
        json!({
            "initiatedBy": { "username": "binnacle" },
            "sync": { "syncStrategy": { "hook": {} } },
        })
    );
    assert!(synced.data["status"]["operationState"].is_null());
    assert_eq!(synced.data["status"]["sync"]["status"], "OutOfSync");

    // An operation already set is not replaced, as Argo CD refuses it too.
    let again = argo::sync(&client, &ns, "docs").await.unwrap_err();
    assert!(
        format!("{again:?}").contains("already in progress"),
        "{again:?}"
    );
}
