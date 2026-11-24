//! Integration tests of the YAML edit against the k3d cluster; see tests/auth.rs for how `make it` runs them.
use binnacle_kube::{ConnectError, Kind, Kubeconfig, WatchManager, actions, detail};
use k8s_openapi::api::core::v1::ConfigMap;
use kube::api::{Api, PostParams};
use kube::{Client, core::ObjectMeta};
use serde_json::{Value, json};

/// An admin client, the ConfigMap kind and a ConfigMap `name` in the default namespace, created with `key: one` if an
/// earlier run did not leave it.
async fn config_map(name: &str) -> (Client, Kind) {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    let manager = WatchManager::new(kubeconfig, Default::default(), Default::default());
    let client = manager.client(&context).await.unwrap();
    let kind = manager
        .kinds(&context)
        .await
        .unwrap()
        .iter()
        .find(|kind| kind.resource.group.is_empty() && kind.resource.kind == "ConfigMap")
        .cloned()
        .unwrap();
    let object = ConfigMap {
        metadata: ObjectMeta {
            name: Some(name.into()),
            ..Default::default()
        },
        data: Some([("key".to_string(), "one".to_string())].into()),
        ..Default::default()
    };
    match Api::<ConfigMap>::namespaced(client.clone(), "default")
        .create(&PostParams::default(), &object)
        .await
    {
        Err(kube::Error::Api(status)) if status.code == 409 => {}
        created => {
            created.unwrap();
        }
    }
    (client, kind)
}

async fn live(client: &Client, kind: &Kind, name: &str) -> Value {
    detail::read(client, kind, "default", name, &[])
        .await
        .unwrap()
        .object
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn a_dry_run_reports_what_the_api_server_refuses_and_stores_nothing() {
    let name = "binnacle-it-edit-dry-run";
    let (client, kind) = config_map(name).await;
    let read = live(&client, &kind, name).await;

    let mut unknown = read.clone();
    unknown["spec"] = json!({ "replicas": 2 });
    let refused = actions::replace(&client, &kind, "default", name, &unknown, true).await;
    assert!(
        matches!(&refused, Err(ConnectError::Failed { message }) if message.contains("unknown field \"spec\"")),
        "{refused:?}"
    );

    let mut changed = read.clone();
    changed["data"]["key"] = json!("checked");
    let checked = actions::replace(&client, &kind, "default", name, &changed, true)
        .await
        .unwrap();
    assert_eq!(checked["data"]["key"], "checked");
    assert_eq!(
        live(&client, &kind, name).await,
        read,
        "a dry run stores nothing"
    );
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn a_replace_of_a_version_changed_since_the_read_is_a_conflict() {
    let name = "binnacle-it-edit-conflict";
    let (client, kind) = config_map(name).await;
    let read = live(&client, &kind, name).await;

    let mut first = read.clone();
    first["data"]["key"] = json!(format!("{}-1", read["metadata"]["resourceVersion"]));
    let stored = actions::replace(&client, &kind, "default", name, &first, false)
        .await
        .unwrap();
    assert_eq!(stored["data"], first["data"]);
    assert!(stored["metadata"].get("managedFields").is_none());

    let mut stale = read.clone();
    stale["data"]["key"] = json!("stale");
    for dry_run in [true, false] {
        let refused = actions::replace(&client, &kind, "default", name, &stale, dry_run).await;
        assert!(
            matches!(&refused, Err(ConnectError::Conflict { .. })),
            "{refused:?}"
        );
    }

    let mut unversioned = stale.clone();
    unversioned["metadata"]
        .as_object_mut()
        .unwrap()
        .remove("resourceVersion");
    let refused = actions::replace(&client, &kind, "default", name, &unversioned, false).await;
    assert!(
        matches!(&refused, Err(ConnectError::Failed { message }) if message.contains("resourceVersion")),
        "{refused:?}"
    );
    assert_eq!(live(&client, &kind, name).await["data"], first["data"]);
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn the_schema_document_holds_the_schema_of_the_kind() {
    let (client, kind) = config_map("binnacle-it-edit-dry-run").await;
    let document = detail::schema(&client, &kind).await.unwrap();
    assert!(
        document["components"]["schemas"]["io.k8s.api.core.v1.ConfigMap"]["properties"]["data"]
            .is_object()
    );
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn a_changed_field_that_its_creator_owns_is_foreign() {
    let name = "binnacle-it-edit-foreign";
    let (client, kind) = config_map(name).await;
    let mut changed = live(&client, &kind, name).await;
    changed["data"]["key"] = json!("changed");
    let foreign = actions::foreign_fields(&client, &kind, "default", name, &changed)
        .await
        .unwrap();
    assert!(
        foreign
            .iter()
            .any(|owned| owned.field == "data.key" && owned.manager != "binnacle"),
        "{foreign:?}"
    );
}
