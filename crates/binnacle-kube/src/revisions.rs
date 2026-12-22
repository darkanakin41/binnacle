//! The revisions of a Deployment, which Kubernetes keeps as its ReplicaSets.
use kube::Client;
use serde_json::Value;

use crate::ConnectError;
use crate::detail::label_selector;

const REVISION: &str = "deployment.kubernetes.io/revision";
/// The revisions a ReplicaSet had before a rollback to it gave it a new number.
const HISTORY: &str = "deployment.kubernetes.io/revision-history";

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Revision {
    pub revision: u64,
    /// When its ReplicaSet was made, RFC 3339: its first rollout, before the ones `reused` tells of.
    pub created: String,
    /// The Deployment came back to this revision, which Kubernetes then numbers again without a time.
    pub reused: bool,
    /// The one the Deployment runs or rolls out to now.
    pub current: bool,
    /// The pod template, without the label the controller adds, so it can go back in the Deployment.
    pub template: Value,
}

/// The revisions of the Deployment `name`, newest first.
pub async fn revisions(
    client: &Client,
    namespace: &str,
    name: &str,
) -> Result<Vec<Revision>, ConnectError> {
    let apps = format!("/apis/apps/v1/namespaces/{namespace}");
    let deployment = get(client, &format!("{apps}/deployments/{name}")).await?;
    let selector = label_selector(&deployment["spec"]["selector"]).unwrap_or_default();
    let selector = form_urlencoded::byte_serialize(selector.as_bytes()).collect::<String>();
    let mut list = get(
        client,
        &format!("{apps}/replicasets?labelSelector={selector}"),
    )
    .await?;
    let items = match list["items"].take() {
        Value::Array(items) => items,
        _ => Vec::new(),
    };
    Ok(of(&deployment, items))
}

async fn get(client: &Client, uri: &str) -> Result<Value, ConnectError> {
    let request = http::Request::get(uri).body(Vec::new())?;
    Ok(client.request(request).await?)
}

fn of(deployment: &Value, replica_sets: Vec<Value>) -> Vec<Revision> {
    let uid = &deployment["metadata"]["uid"];
    let now = &deployment["metadata"]["annotations"][REVISION];
    let mut revisions: Vec<_> = replica_sets
        .into_iter()
        .filter(|set| {
            set["metadata"]["ownerReferences"]
                .as_array()
                .is_some_and(|owners| {
                    owners
                        .iter()
                        .any(|owner| owner["controller"] == true && owner["uid"] == *uid)
                })
        })
        .filter_map(|mut set| {
            let mut template = set["spec"]["template"].take();
            if let Some(labels) = template["metadata"]["labels"].as_object_mut() {
                labels.remove("pod-template-hash");
            }
            let metadata = &set["metadata"];
            let number = &metadata["annotations"][REVISION];
            Some(Revision {
                revision: number.as_str()?.parse().ok()?,
                created: metadata["creationTimestamp"].as_str()?.into(),
                reused: metadata["annotations"][HISTORY].is_string(),
                current: number == now,
                template,
            })
        })
        .collect();
    revisions.sort_by_key(|revision| std::cmp::Reverse(revision.revision));
    revisions
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot::fake;
    use serde_json::json;

    fn replica_set(owner: &str, revision: &str, history: Option<&str>, image: &str) -> Value {
        let mut annotations = json!({ REVISION: revision });
        if let Some(history) = history {
            annotations[HISTORY] = json!(history);
        }
        json!({
            "metadata": {
                "name": format!("web-{revision}"),
                "creationTimestamp": "2026-12-01T10:00:00Z",
                "annotations": annotations,
                "ownerReferences": [{ "kind": "Deployment", "uid": owner, "controller": true }],
            },
            "spec": { "template": {
                "metadata": { "labels": { "app": "web", "pod-template-hash": "5d4f" } },
                "spec": { "containers": [{ "name": "web", "image": image }] },
            } },
        })
    }

    #[tokio::test]
    async fn revisions_are_the_replica_sets_the_deployment_owns_newest_first() {
        let (client, requests) = fake::server(|uri| match uri {
            "/apis/apps/v1/namespaces/shop/deployments/web" => Ok(json!({
                "metadata": { "uid": "u", "annotations": { REVISION: "10" } },
                "spec": { "selector": { "matchLabels": { "app": "web" } } },
            })),
            "/apis/apps/v1/namespaces/shop/replicasets?labelSelector=app%3Dweb" => {
                Ok(json!({ "items": [
                    replica_set("u", "9", None, "web:2"),
                    replica_set("other", "11", None, "web:9"),
                    replica_set("u", "10", Some("3,8"), "web:1"),
                ] }))
            }
            _ => Err(404),
        });
        let read = revisions(&client, "shop", "web").await.unwrap();
        assert_eq!(requests.lock().unwrap().uris.len(), 2);
        let shown: Vec<_> = read
            .iter()
            .map(|one| (one.revision, one.current, one.reused))
            .collect();
        assert_eq!(shown, [(10, true, true), (9, false, false)]);
        assert_eq!(
            read[0].template,
            json!({
                "metadata": { "labels": { "app": "web" } },
                "spec": { "containers": [{ "name": "web", "image": "web:1" }] },
            })
        );
    }
}
