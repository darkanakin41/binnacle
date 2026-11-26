//! Integration test of the External Secrets Operator chain and its Force sync, against the k3d cluster where `make it`
//! installs ESO; see tests/auth.rs for how `make it` runs it. ESO's fake provider serves the remote values.
use std::panic::AssertUnwindSafe;
use std::time::Duration;

use binnacle_kube::secrets::MASK;
use binnacle_kube::{Kind, Kubeconfig, actions, client, detail};
use futures::FutureExt;
use k8s_openapi::api::core::v1::{Namespace, Secret, ServiceAccount};
use kube::Client;
use kube::api::{Api, DeleteParams, DynamicObject, ListParams, PostParams, ResourceExt};
use kube::core::ApiResource;
use serde_json::{Value, json};

/// Labels the namespace and the ClusterSecretStore of this test, so that any run removes what a failed one left.
const FAKES: &str = "binnacle.dev/it=eso";

async fn k3d() -> Client {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap()
}

fn eso(kind: &str, plural: &str, namespaced: bool) -> Kind {
    Kind {
        resource: ApiResource {
            group: "external-secrets.io".into(),
            version: "v1".into(),
            api_version: "external-secrets.io/v1".into(),
            kind: kind.into(),
            plural: plural.into(),
        },
        namespaced,
    }
}

fn api(client: &Client, kind: &Kind, namespace: &str) -> Api<DynamicObject> {
    if kind.namespaced {
        Api::namespaced_with(client.clone(), namespace, &kind.resource)
    } else {
        Api::all_with(client.clone(), &kind.resource)
    }
}

async fn create(api: &Api<DynamicObject>, value: Value) {
    let object = serde_json::from_value(value).unwrap();
    api.create(&PostParams::default(), &object).await.unwrap();
}

/// Polls `check` every 500 ms for 60 s.
async fn eventually<F: AsyncFnMut() -> bool>(what: &str, mut check: F) {
    for _ in 0..120 {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    panic!("{what} within 60 s");
}

/// Deletes the stores, then the namespaces, of this test: ESO removes the finalizer of each ExternalSecret.
async fn remove_fakes(client: &Client) {
    let fakes = ListParams::default().labels(FAKES);
    let stores = api(
        client,
        &eso("ClusterSecretStore", "clustersecretstores", false),
        "",
    );
    for store in stores.list(&fakes).await.unwrap() {
        stores
            .delete(&store.name_any(), &DeleteParams::default())
            .await
            .unwrap();
    }
    let namespaces = Api::<Namespace>::all(client.clone());
    for namespace in namespaces.list(&fakes).await.unwrap() {
        if namespace.metadata.deletion_timestamp.is_none() {
            namespaces
                .delete(&namespace.name_any(), &DeleteParams::default())
                .await
                .unwrap();
        }
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster with ESO; run make it"]
async fn follows_the_chain_of_an_external_secret_both_ways_and_forces_a_sync() {
    let client = k3d().await;
    remove_fakes(&client).await;
    let outcome = AssertUnwindSafe(chain_and_force_sync(client.clone()))
        .catch_unwind()
        .await;
    remove_fakes(&client).await;
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

async fn chain_and_force_sync(client: Client) {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let id = format!("binnacle-it-eso-{}", now.unwrap().as_millis());
    let labels = json!({ "binnacle.dev/it": "eso" });
    let namespace =
        serde_json::from_value(json!({ "metadata": { "name": id, "labels": labels } })).unwrap();
    Api::<Namespace>::all(client.clone())
        .create(&PostParams::default(), &namespace)
        .await
        .unwrap();
    // The API server refuses objects in a namespace until a controller creates its default ServiceAccount.
    let accounts = Api::<ServiceAccount>::namespaced(client.clone(), &id);
    eventually("the default ServiceAccount exists", async || {
        accounts.get_opt("default").await.unwrap().is_some()
    })
    .await;

    let store_kind = eso("ClusterSecretStore", "clustersecretstores", false);
    create(
        &api(&client, &store_kind, ""),
        json!({
            "apiVersion": "external-secrets.io/v1", "kind": "ClusterSecretStore",
            "metadata": { "name": id, "labels": labels },
            "spec": { "provider": { "fake": { "data": [{ "key": "db-password", "value": "hunter2" }] } } },
        }),
    )
    .await;
    let external_secret = |name: &str, key: &str| {
        json!({
            "apiVersion": "external-secrets.io/v1", "kind": "ExternalSecret",
            "metadata": { "name": name },
            "spec": {
                "refreshInterval": "1h",
                "secretStoreRef": { "kind": "ClusterSecretStore", "name": id },
                "target": { "name": name },
                "data": [{ "secretKey": "password", "remoteRef": { "key": key } }],
            },
        })
    };
    let es_kind = eso("ExternalSecret", "externalsecrets", true);
    let external_secrets = api(&client, &es_kind, &id);
    create(&external_secrets, external_secret("db", "db-password")).await;
    create(&external_secrets, external_secret("broken", "missing")).await;
    // ESO writes the Secret before it reports the sync, and its first sync fails until the new store turns Ready, so the
    // Secret can exist while the ExternalSecret still says SecretSyncedError. Its Ready condition turns True only after
    // it writes the Secret (pkg/controllers/externalsecret, markAsDone).
    eventually(
        "ESO reports the sync of the db ExternalSecret",
        async || {
            let db = external_secrets.get("db").await.unwrap();
            db.data["status"]["conditions"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|condition| condition["type"] == "Ready" && condition["status"] == "True")
        },
    )
    .await;

    // The failing one reports why on its Ready condition.
    eventually("the broken ExternalSecret reports its error", async || {
        let read = detail::read(&client, &es_kind, &id, "broken", &[])
            .await
            .unwrap();
        read.object["status"]["conditions"][0]["reason"] == "SecretSyncedError"
    })
    .await;

    // Upstream from the Secret: its ExternalSecret, then the store, with the values still masked.
    let secret_kind = Kind {
        resource: ApiResource::erase::<Secret>(&()),
        namespaced: true,
    };
    let read = detail::read(&client, &secret_kind, &id, "db", &[])
        .await
        .unwrap();
    assert_eq!(read.object["data"], json!({ "password": MASK }));
    let chain: Vec<_> = read
        .upstream
        .iter()
        .map(|object| {
            (
                object["kind"].as_str().unwrap(),
                object["metadata"]["name"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        chain,
        [
            ("ExternalSecret", "db"),
            ("ClusterSecretStore", id.as_str())
        ]
    );

    // Downstream from the store: the ExternalSecrets that read from it.
    let read = detail::read(&client, &store_kind, "", &id, &[])
        .await
        .unwrap();
    let mut readers: Vec<_> = read
        .children
        .unwrap()
        .into_iter()
        .map(|child| (child.namespace, child.name, child.health.problem))
        .collect();
    readers.sort();
    assert_eq!(
        readers,
        [
            (id.clone(), "broken".into(), true),
            (id.clone(), "db".into(), false)
        ]
    );

    // ESO refreshes only once the hour is up, unless forced.
    let synced = |object: &DynamicObject| object.data["status"]["syncedResourceVersion"].clone();
    let before = synced(&external_secrets.get("db").await.unwrap());
    actions::force_sync(&client, &es_kind, &id, "db")
        .await
        .unwrap();
    let forced = external_secrets.get("db").await.unwrap();
    assert!(
        forced.annotations().contains_key("force-sync"),
        "{forced:?}"
    );
    eventually("ESO syncs the ExternalSecret again", async || {
        synced(&external_secrets.get("db").await.unwrap()) != before
    })
    .await;
}
