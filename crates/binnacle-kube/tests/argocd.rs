//! Integration tests of the Argo CD API against the Argo CD that `make it` installs in `argocd`, with the Helm chart
//! repository e2e/fixtures/argo-cd.yaml serves; see tests/auth.rs for how it runs them. The test reaches argocd-server
//! through a port-forward, as a user without an Ingress would, and removes what it created, even on a panic.
use std::panic::AssertUnwindSafe;
use std::time::Duration;

use binnacle_kube::forward::{Forward, Target, TargetKind};
use binnacle_kube::{ConnectError, Kubeconfig, argo, argocd, client};
use futures::FutureExt;
use k8s_openapi::api::core::v1::{ConfigMap, Namespace, Secret};
use kube::Client;
use kube::api::{Api, DeleteParams, DynamicObject, ListParams, Patch, PatchParams, PostParams};
use serde_json::{Value, json};

const ARGOCD: &str = "argocd";
/// Labels the Application and its namespace, so that any run removes what a failed one left.
const FAKES: &str = "binnacle.dev/it=argocd";

async fn k3d() -> Client {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap()
}

/// Polls `check` every second for 180 s: a sync fetches the chart, and the controller compares again after a change.
async fn eventually<F: AsyncFnMut() -> bool>(what: &str, mut check: F) {
    for _ in 0..180 {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    panic!("{what} within 180 s");
}

/// A session token of the admin, whose password Argo CD generated at install, through the API server's service proxy.
async fn admin_token(client: &Client) -> String {
    let secret = Api::<Secret>::namespaced(client.clone(), ARGOCD)
        .get("argocd-initial-admin-secret")
        .await
        .unwrap();
    let password = String::from_utf8(secret.data.unwrap()["password"].0.clone()).unwrap();
    let request = http::Request::post(format!(
        "/api/v1/namespaces/{ARGOCD}/services/argocd-server:http/proxy/api/v1/session"
    ))
    .header(http::header::CONTENT_TYPE, "application/json")
    .body(
        json!({ "username": "admin", "password": password })
            .to_string()
            .into_bytes(),
    )
    .unwrap();
    let session: Value = client.request(request).await.unwrap();
    session["token"].as_str().unwrap().to_owned()
}

fn applications(client: &Client) -> Api<DynamicObject> {
    Api::namespaced_with(client.clone(), ARGOCD, &argo::application())
}

async fn remove_fakes(client: &Client) {
    for app in applications(client)
        .list(&ListParams::default().labels(FAKES))
        .await
        .unwrap()
    {
        let name = app.metadata.name.unwrap();
        applications(client)
            .delete(&name, &DeleteParams::default())
            .await
            .unwrap();
    }
    let namespaces = Api::<Namespace>::all(client.clone());
    for namespace in namespaces
        .list(&ListParams::default().labels(FAKES))
        .await
        .unwrap()
    {
        if namespace.metadata.deletion_timestamp.is_none() {
            let name = namespace.metadata.name.unwrap();
            namespaces
                .delete(&name, &DeleteParams::default())
                .await
                .unwrap();
        }
    }
}

/// Points the Application at the chart `version`, syncs it through the Kubernetes API, and waits for the sync.
async fn sync_to(client: &Client, name: &str, version: &str) {
    let patch = json!({ "spec": { "source": { "targetRevision": version } } });
    applications(client)
        .patch(name, &PatchParams::default(), &Patch::Merge(&patch))
        .await
        .unwrap();
    argo::sync(client, ARGOCD, name).await.unwrap();
    eventually(&format!("the sync to {version}"), async || {
        let app = applications(client).get(name).await.unwrap();
        let state = &app.data["status"]["operationState"];
        assert_ne!(state["phase"], "Failed", "the sync failed: {state}");
        assert_ne!(state["phase"], "Error", "the sync failed: {state}");
        app.data["operation"].is_null()
            && state["phase"] == "Succeeded"
            && state["syncResult"]["revision"] == version
    })
    .await;
}

const NOT_ACCEPTED: &str = "Argo CD did not accept the token.";

fn message(refused: Result<impl Sized, ConnectError>) -> String {
    match refused {
        Err(ConnectError::Failed { message }) => message,
        Err(other) => panic!("refused with {other:?}"),
        Ok(_) => panic!("refused"),
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster with Argo CD; run make it"]
async fn diffs_lists_the_history_and_rolls_back_an_application() {
    let client = k3d().await;
    remove_fakes(&client).await;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let name = format!("binnacle-it-argocd-{}", now.unwrap().as_millis());
    let app = serde_json::from_value::<DynamicObject>(json!({
        "apiVersion": "argoproj.io/v1alpha1", "kind": "Application",
        "metadata": { "name": name, "labels": { "binnacle.dev/it": "argocd" } },
        "spec": {
            "project": "default",
            "source": { "repoURL": "http://e2e-charts.argocd.svc.cluster.local", "chart": "e2e-config", "targetRevision": "0.1.0" },
            "destination": { "server": "https://kubernetes.default.svc", "namespace": name },
            "syncPolicy": {
                "syncOptions": ["CreateNamespace=true"],
                "managedNamespaceMetadata": { "labels": { "binnacle.dev/it": "argocd" } },
            },
        },
    }))
    .unwrap();
    applications(&client)
        .create(&PostParams::default(), &app)
        .await
        .unwrap();

    let run = AssertUnwindSafe(async {
        let target = Target {
            namespace: ARGOCD.into(),
            kind: TargetKind::Service,
            name: "argocd-server".into(),
            port: 80,
        };
        let forward = Forward::start(&client, target, 0).await.unwrap();
        let url = format!("http://127.0.0.1:{}", forward.local_port);
        let admin = argocd::server(&url, admin_token(&client).await).unwrap();

        sync_to(&client, &name, "0.1.0").await;
        sync_to(&client, &name, "0.2.0").await;
        let history = argocd::history(&admin, ARGOCD, &name).await.unwrap();
        let revisions: Vec<_> = history.iter().map(|entry| &entry["revision"]).collect();
        assert_eq!(revisions, ["0.2.0", "0.1.0"], "newest first");
        let first = history[1]["id"].as_i64().unwrap();

        let configs = Api::<ConfigMap>::namespaced(client.clone(), &name);
        let drift = json!({ "data": { "greeting": "drifted" } });
        configs
            .patch("e2e-config", &PatchParams::default(), &Patch::Merge(&drift))
            .await
            .unwrap();
        eventually("the diff of the drifted ConfigMap", async || {
            let differences = argocd::diff(&admin, ARGOCD, &name).await.unwrap();
            differences.iter().any(|difference| {
                difference.kind == "ConfigMap"
                    && difference.name == "e2e-config"
                    && difference.desired["data"]["greeting"] == "hello"
                    && difference.live["data"]["greeting"] == "drifted"
            })
        })
        .await;

        // Argo CD's roles apply: its built-in readonly role reads the history, but may not roll back.
        let account = argocd::call(
            &admin,
            http::Method::POST,
            "/api/v1/account/binnacle-viewer/token",
            Some(json!({ "name": "binnacle-viewer" })),
        )
        .await
        .unwrap();
        let viewer = argocd::server(&url, account["token"].as_str().unwrap().into()).unwrap();
        assert_eq!(
            argocd::history(&viewer, ARGOCD, &name).await.unwrap().len(),
            2
        );
        let refused = message(argocd::rollback(&viewer, ARGOCD, &name, first).await);
        // Argo CD v3.6 names no right for a rollback, so the message only says one lacks.
        assert!(refused.starts_with("The Argo CD account "), "{refused}");
        let stranger = argocd::server(&url, "not-a-token".into()).unwrap();
        let refused = message(argocd::history(&stranger, ARGOCD, &name).await);
        assert!(refused.starts_with(NOT_ACCEPTED), "{refused}");

        argocd::rollback(&admin, ARGOCD, &name, first)
            .await
            .unwrap();
        eventually("the rollback to 0.1.0", async || {
            let config = configs.get("e2e-config").await.unwrap();
            config
                .data
                .unwrap_or_default()
                .get("release")
                .map(String::as_str)
                == Some("0.1.0")
        })
        .await;
    })
    .catch_unwind()
    .await;

    remove_fakes(&client).await;
    if let Err(panic) = run {
        std::panic::resume_unwind(panic);
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster with Argo CD; run make it"]
async fn the_test_names_the_account_of_a_token_argo_cd_accepts() {
    let client = k3d().await;
    let target = Target {
        namespace: ARGOCD.into(),
        kind: TargetKind::Service,
        name: "argocd-server".into(),
        port: 80,
    };
    let forward = Forward::start(&client, target, 0).await.unwrap();
    let url = format!("http://127.0.0.1:{}", forward.local_port);

    let admin = argocd::server(&url, admin_token(&client).await).unwrap();
    assert_eq!(argocd::account(&admin).await.unwrap(), "admin");
    for wrong in ["not-a-token", "eyJhbGciOiJIUzI1NiJ9.e30.c2lnbmF0dXJl"] {
        let stranger = argocd::server(&url, wrong.into()).unwrap();
        let refused = message(argocd::account(&stranger).await);
        assert!(refused.starts_with(NOT_ACCEPTED), "{wrong}: {refused}");
    }
}
