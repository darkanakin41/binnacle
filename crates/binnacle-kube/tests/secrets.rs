//! Integration test of how the app reads Secrets, against the k3d cluster; see tests/auth.rs for how `make it` runs it.
//! The client records every request it sends, which tells `get` (a GET on one object) from `list` (a GET on the
//! collection): the API server audit log would need the shared k3d cluster recreated with audit flags.
use std::panic::AssertUnwindSafe;
use std::sync::{Arc, Mutex};

use binnacle_kube::secrets::{MASK, value};
use binnacle_kube::{Kind, Kubeconfig, actions, detail};
use futures::FutureExt;
use k8s_openapi::api::core::v1::{Namespace, Secret};
use kube::api::{Api, DeleteParams, ListParams, PostParams, ResourceExt};
use kube::client::{Body, ClientBuilder};
use kube::config::KubeConfigOptions;
use kube::core::ApiResource;
use kube::{Client, Config};
use serde_json::json;

/// Labels the namespaces of this test, so that any run removes what a failed one left.
const FAKES: &str = "binnacle.dev/it=secrets";
/// What `kubectl apply` leaves on a Secret, values included.
const APPLIED: &str = "kubectl.kubernetes.io/last-applied-configuration";

type Requests = Arc<Mutex<Vec<String>>>;

/// A client of the k3d cluster, and the "METHOD path" of each request it sends.
async fn recording_k3d() -> (Client, Requests) {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let config = Config::from_custom_kubeconfig(kubeconfig, &KubeConfigOptions::default())
        .await
        .unwrap();
    let requests = Requests::default();
    let record = requests.clone();
    let layer = tower::util::MapRequestLayer::new(move |request: http::Request<Body>| {
        let line = format!("{} {}", request.method(), request.uri().path());
        record.lock().unwrap().push(line);
        request
    });
    let client = ClientBuilder::try_from(config)
        .unwrap()
        .with_layer(&layer)
        .build();
    (client, requests)
}

async fn remove_fakes(client: &Client) {
    let namespaces = Api::<Namespace>::all(client.clone());
    for namespace in namespaces
        .list(&ListParams::default().labels(FAKES))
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
#[ignore = "needs the k3d cluster; run make it"]
async fn reads_a_secret_with_list_and_its_value_with_get_only_on_reveal() {
    let (client, requests) = recording_k3d().await;
    remove_fakes(&client).await;
    let outcome = AssertUnwindSafe(read_then_reveal(client.clone(), requests))
        .catch_unwind()
        .await;
    remove_fakes(&client).await;
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

async fn read_then_reveal(client: Client, requests: Requests) {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let ns = format!("binnacle-it-secrets-{}", now.unwrap().as_millis());
    let namespace = serde_json::from_value(
        json!({ "metadata": { "name": ns, "labels": { "binnacle.dev/it": "secrets" } } }),
    )
    .unwrap();
    Api::<Namespace>::all(client.clone())
        .create(&PostParams::default(), &namespace)
        .await
        .unwrap();
    let secret = serde_json::from_value(json!({
        "metadata": { "name": "db", "annotations": { APPLIED: "{\"stringData\":{\"password\":\"hunter2\"}}" } },
        "stringData": { "user": "admin", "password": "hunter2" },
    }))
    .unwrap();
    Api::<Secret>::namespaced(client.clone(), &ns)
        .create(&PostParams::default(), &secret)
        .await
        .unwrap();
    let get = format!("GET /api/v1/namespaces/{ns}/secrets/db");
    let gets = || {
        requests
            .lock()
            .unwrap()
            .iter()
            .filter(|line| **line == get)
            .count()
    };
    requests.lock().unwrap().clear();

    // What the detail, its Overview and its YAML show.
    let kind = Kind {
        resource: ApiResource::erase::<Secret>(&()),
        namespaced: true,
    };
    let read = detail::read(&client, &kind, &ns, "db", &[]).await.unwrap();
    assert_eq!(
        read.object["data"],
        json!({ "password": MASK, "user": MASK })
    );
    assert_eq!(read.object["metadata"]["annotations"][APPLIED], MASK);
    assert!(
        requests
            .lock()
            .unwrap()
            .contains(&format!("GET /api/v1/namespaces/{ns}/secrets")),
        "the detail lists the Secret: {requests:?}"
    );
    assert_eq!(gets(), 0, "no get before a reveal: {requests:?}");

    assert_eq!(
        value(&client, &ns, "db", "password").await.unwrap(),
        "hunter2"
    );
    assert_eq!(gets(), 1, "the reveal gets the Secret: {requests:?}");

    // An edit of the masked object changes only the value the user typed.
    let mut edited = read.object.clone();
    edited["data"]["user"] = json!("cm9vdA==");
    let stored = actions::apply(&client, &kind, &ns, "db", &edited, true, false)
        .await
        .unwrap();
    assert_eq!(stored["data"], json!({ "password": MASK, "user": MASK }));
    let live = Api::<Secret>::namespaced(client.clone(), &ns)
        .get("db")
        .await
        .unwrap();
    let text = |key: &str| String::from_utf8(live.data.as_ref().unwrap()[key].0.clone()).unwrap();
    assert_eq!(
        (text("user"), text("password")),
        ("root".into(), "hunter2".into())
    );
    assert!(live.annotations()[APPLIED].contains("hunter2"));
}
