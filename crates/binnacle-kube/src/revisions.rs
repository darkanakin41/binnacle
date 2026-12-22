//! The revisions of a workload, which Kubernetes keeps as the ReplicaSets of a Deployment and as ControllerRevisions.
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

/// When a workload began to roll out a revision, in Unix seconds.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Rollout {
    pub revision: u64,
    pub at: i64,
}

/// The revisions of the Deployment `name`, newest first.
pub async fn revisions(
    client: &Client,
    namespace: &str,
    name: &str,
) -> Result<Vec<Revision>, ConnectError> {
    let (deployment, sets) = read(client, namespace, "deployments", name, "replicasets").await?;
    Ok(of(&deployment, sets))
}

/// The rollouts of the workload `name` whose time Kubernetes still knows, oldest first. A ReplicaSet stands for its
/// Deployment. None for a `kind` that has no rollouts.
pub async fn rollouts(
    client: &Client,
    kind: &str,
    namespace: &str,
    name: &str,
) -> Result<Vec<Rollout>, ConnectError> {
    let owner;
    let (plural, name) = match kind {
        "Deployment" => ("deployments", name),
        "StatefulSet" => ("statefulsets", name),
        "DaemonSet" => ("daemonsets", name),
        "ReplicaSet" => {
            owner = get(
                client,
                &format!("/apis/apps/v1/namespaces/{namespace}/replicasets/{name}"),
            )
            .await?;
            match controller(&owner) {
                Some(deployment) if deployment["kind"] == "Deployment" => (
                    "deployments",
                    deployment["name"].as_str().unwrap_or_default(),
                ),
                _ => return Ok(Vec::new()),
            }
        }
        _ => return Ok(Vec::new()),
    };
    if plural == "deployments" {
        let (deployment, sets) = read(client, namespace, plural, name, "replicasets").await?;
        return Ok(deployment_rollouts(&deployment, of(&deployment, sets)));
    }
    let (workload, kept) = read(client, namespace, plural, name, "controllerrevisions").await?;
    Ok(controller_rollouts(&workload, &kept))
}

/// The workload and the objects of the kind `kept` its selector matches.
async fn read(
    client: &Client,
    namespace: &str,
    plural: &str,
    name: &str,
    kept: &str,
) -> Result<(Value, Vec<Value>), ConnectError> {
    let apps = format!("/apis/apps/v1/namespaces/{namespace}");
    let workload = get(client, &format!("{apps}/{plural}/{name}")).await?;
    let selector = label_selector(&workload["spec"]["selector"]).unwrap_or_default();
    let selector = form_urlencoded::byte_serialize(selector.as_bytes()).collect::<String>();
    let mut list = get(client, &format!("{apps}/{kept}?labelSelector={selector}")).await?;
    let items = match list["items"].take() {
        Value::Array(items) => items,
        _ => Vec::new(),
    };
    Ok((workload, items))
}

async fn get(client: &Client, uri: &str) -> Result<Value, ConnectError> {
    let request = http::Request::get(uri).body(Vec::new())?;
    Ok(client.request(request).await?)
}

fn controller(object: &Value) -> Option<&Value> {
    object["metadata"]["ownerReferences"]
        .as_array()?
        .iter()
        .find(|owner| owner["controller"] == true)
}

fn controlled_by(object: &Value, owner: &Value) -> bool {
    controller(object).is_some_and(|found| found["uid"] == owner["metadata"]["uid"])
}

fn seconds(time: &str) -> Option<i64> {
    Some(time.parse::<jiff::Timestamp>().ok()?.as_second())
}

fn deployment_rollouts(deployment: &Value, revisions: Vec<Revision>) -> Vec<Rollout> {
    // The creation of a reused ReplicaSet is not when it came back. For the current one this condition tells when that
    // rollout last progressed; Kubernetes keeps no time for an older one.
    let progressed = deployment["status"]["conditions"]
        .as_array()
        .and_then(|all| all.iter().find(|one| one["type"] == "Progressing"))
        .and_then(|condition| condition["lastUpdateTime"].as_str());
    revisions
        .into_iter()
        .rev()
        .filter_map(|one| {
            let time = match (one.reused, one.current) {
                (false, _) => Some(one.created.as_str()),
                (true, true) => progressed,
                (true, false) => None,
            };
            Some(Rollout {
                revision: one.revision,
                at: seconds(time?)?,
            })
        })
        .collect()
}

fn controller_rollouts(workload: &Value, kept: &[Value]) -> Vec<Rollout> {
    let mut rollouts: Vec<_> = kept
        .iter()
        .filter(|one| controlled_by(one, workload))
        .filter_map(|one| {
            Some(Rollout {
                revision: one["revision"].as_u64()?,
                at: seconds(one["metadata"]["creationTimestamp"].as_str()?)?,
            })
        })
        .collect();
    rollouts.sort_by_key(|one| one.revision);
    // One made before a lower revision was reused under a new number, at a time Kubernetes does not keep.
    let mut latest = i64::MIN;
    rollouts.retain(|one| {
        let kept = one.at >= latest;
        latest = latest.max(one.at);
        kept
    });
    rollouts
}

fn of(deployment: &Value, replica_sets: Vec<Value>) -> Vec<Revision> {
    let now = &deployment["metadata"]["annotations"][REVISION];
    let mut revisions: Vec<_> = replica_sets
        .into_iter()
        .filter(|set| controlled_by(set, deployment))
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

    #[tokio::test]
    async fn a_replica_set_tells_the_rollouts_of_its_deployment() {
        let (client, _) = fake::server(|uri| match uri {
            "/apis/apps/v1/namespaces/shop/replicasets/web-9" => {
                let mut set = replica_set("u", "9", None, "web:2");
                set["metadata"]["ownerReferences"][0]["name"] = json!("web");
                Ok(set)
            }
            "/apis/apps/v1/namespaces/shop/deployments/web" => Ok(json!({
                "metadata": { "uid": "u", "annotations": { REVISION: "10" } },
                "spec": { "selector": { "matchLabels": { "app": "web" } } },
                "status": { "conditions": [{ "type": "Progressing", "lastUpdateTime": "2026-12-01T12:00:00Z" }] },
            })),
            "/apis/apps/v1/namespaces/shop/replicasets?labelSelector=app%3Dweb" => {
                Ok(json!({ "items": [
                    replica_set("u", "10", Some("3"), "web:1"),
                    replica_set("u", "8", Some("2"), "web:0"),
                    replica_set("u", "9", None, "web:2"),
                ] }))
            }
            _ => Err(404),
        });
        let read = rollouts(&client, "ReplicaSet", "shop", "web-9")
            .await
            .unwrap();
        let shown: Vec<_> = read.iter().map(|one| (one.revision, one.at)).collect();
        assert_eq!(shown, [(9, 1_796_119_200), (10, 1_796_126_400)]);
        assert_eq!(rollouts(&client, "Job", "shop", "web").await.unwrap(), []);
    }

    #[test]
    fn a_controller_revision_made_before_a_lower_one_has_no_known_rollout() {
        let kept = |owner: &str, revision: u64, hour: u8| {
            json!({ "revision": revision, "metadata": {
                "creationTimestamp": format!("2026-12-01T{hour}:00:00Z"),
                "ownerReferences": [{ "uid": owner, "controller": true }],
            } })
        };
        let workload = json!({ "metadata": { "uid": "u" } });
        let all = [
            kept("u", 4, 10),
            kept("u", 2, 11),
            kept("u", 3, 12),
            kept("x", 5, 13),
        ];
        let shown: Vec<_> = controller_rollouts(&workload, &all)
            .iter()
            .map(|one| one.revision)
            .collect();
        assert_eq!(shown, [2, 3]);
    }
}
