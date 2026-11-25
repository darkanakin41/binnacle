//! Integration tests of the YAML edit against the k3d cluster; see tests/auth.rs for how `make it` runs them.
use binnacle_kube::{ConnectError, Kind, Kubeconfig, WatchManager, actions, detail};
use k8s_openapi::api::apps::v1::Deployment;
use k8s_openapi::api::core::v1::ConfigMap;
use kube::api::{Api, DeleteParams, PostParams};
use kube::{Client, core::ObjectMeta};
use serde_json::{Value, json};

/// An admin client and the served kind `group`/`name`.
async fn admin(group: &str, name: &str) -> (Client, Kind) {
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
        .find(|kind| kind.resource.group == group && kind.resource.kind == name)
        .cloned()
        .unwrap();
    (client, kind)
}

/// An admin client, the ConfigMap kind and a ConfigMap `name` in the default namespace, created with `key: one` if an
/// earlier run did not leave it.
async fn config_map(name: &str) -> (Client, Kind) {
    let (client, kind) = admin("", "ConfigMap").await;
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
    let refused = actions::apply(&client, &kind, "default", name, &unknown, false, true).await;
    assert!(
        matches!(&refused, Err(ConnectError::Failed { message }) if message.contains(".spec: field not declared in schema")),
        "{refused:?}"
    );

    let mut changed = read.clone();
    changed["data"]["key"] = json!("checked");
    let checked = actions::apply(&client, &kind, "default", name, &changed, true, true)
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
async fn a_save_of_a_version_changed_since_the_read_is_a_conflict() {
    let name = "binnacle-it-edit-conflict";
    let (client, kind) = config_map(name).await;
    let read = live(&client, &kind, name).await;

    let mut first = read.clone();
    first["data"]["key"] = json!(format!("{}-1", read["metadata"]["resourceVersion"]));
    let stored = actions::apply(&client, &kind, "default", name, &first, true, false)
        .await
        .unwrap();
    assert_eq!(stored["data"], first["data"]);
    assert!(stored["metadata"].get("managedFields").is_none());

    let mut stale = read.clone();
    stale["data"]["key"] = json!("stale");
    for dry_run in [true, false] {
        let refused = actions::apply(&client, &kind, "default", name, &stale, true, dry_run).await;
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
    let refused = actions::apply(&client, &kind, "default", name, &unversioned, true, false).await;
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

/// The Deployment `name` in the default namespace once its controller has written its status, read again.
async fn settled(client: &Client, kind: &Kind, name: &str) -> Value {
    for _ in 0..120 {
        let object = live(client, kind, name).await;
        let status = &object["status"];
        let available = status["conditions"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|condition| condition["type"] == "Available" && condition["status"] == "True");
        if available && status["observedGeneration"] == object["metadata"]["generation"] {
            return object;
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    panic!("the deployment {name} did not settle");
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn a_save_changes_and_removes_fields_and_names_the_manager_of_a_field_it_changes() {
    let name = "binnacle-it-edit-apply";
    let (client, kind) = admin("apps", "Deployment").await;
    let deployments = Api::<Deployment>::namespaced(client.clone(), "default");
    match deployments.delete(name, &DeleteParams::default()).await {
        Err(kube::Error::Api(status)) if status.code == 404 => {}
        deleted => {
            deleted.unwrap();
        }
    }
    let created = serde_json::from_value(json!({
        "metadata": { "name": name, "annotations": { "owned": "one", "removed": "yes" } },
        "spec": { "replicas": 0, "selector": { "matchLabels": { "app": name } }, "template": {
            "metadata": { "labels": { "app": name } },
            "spec": { "containers": [{ "name": "web", "image": "busybox" }] } } }
    }))
    .unwrap();
    // As `kubectl create` does, which then owns every field it set.
    let as_kubectl = PostParams {
        field_manager: Some("kubectl-create".into()),
        ..Default::default()
    };
    deployments.create(&as_kubectl, &created).await.unwrap();

    let mut owned = settled(&client, &kind, name).await;
    owned["metadata"]["annotations"]["owned"] = json!("two");
    for dry_run in [true, false] {
        let refused = actions::apply(&client, &kind, "default", name, &owned, false, dry_run).await;
        assert!(
            matches!(&refused, Err(ConnectError::FieldConflict { fields, .. })
                if fields.iter().any(|f| f.field == "metadata.annotations.owned" && f.manager == "kubectl-create")),
            "{refused:?}"
        );
    }

    let mut edited = settled(&client, &kind, name).await;
    edited["metadata"]["labels"] = json!({ "edited": "yes" });
    edited["metadata"]["annotations"]
        .as_object_mut()
        .unwrap()
        .remove("removed");
    for dry_run in [true, false] {
        let stored = actions::apply(&client, &kind, "default", name, &edited, false, dry_run)
            .await
            .unwrap();
        assert_eq!(stored["metadata"]["labels"]["edited"], "yes");
        assert!(
            stored["metadata"]["annotations"].get("removed").is_none(),
            "{stored}"
        );
    }
    let saved = live(&client, &kind, name).await;
    assert_eq!(saved["metadata"]["labels"]["edited"], "yes");
    assert!(saved["metadata"]["annotations"].get("removed").is_none());
    assert!(saved["metadata"].get("managedFields").is_none());

    let mut forced = settled(&client, &kind, name).await;
    forced["metadata"]["annotations"]["owned"] = json!("two");
    let stored = actions::apply(&client, &kind, "default", name, &forced, true, false)
        .await
        .unwrap();
    assert_eq!(stored["metadata"]["annotations"]["owned"], "two");
}
