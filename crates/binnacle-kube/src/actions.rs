//! The write actions on one object. The app confirms each one before it calls them.
use std::time::Duration;

use k8s_openapi::api::core::v1::{Node, Pod};
use kube::Client;
use kube::api::{Api, DeleteParams, EvictParams, ListParams, Patch, PatchParams, PostParams};
use kube::core::{DynamicObject, Request, Resource};
use serde_json::{Value, json};

use crate::{ConnectError, Kind};

fn api(client: &Client, kind: &Kind, namespace: &str) -> Api<DynamicObject> {
    if kind.namespaced {
        Api::namespaced_with(client.clone(), namespace, &kind.resource)
    } else {
        Api::all_with(client.clone(), &kind.resource)
    }
}

/// Deletes the object `name` of `kind`, in `namespace` (empty for a cluster-scoped kind), with its default grace period.
pub async fn delete(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
) -> Result<(), ConnectError> {
    api(client, kind, namespace)
        .delete(name, &DeleteParams::default())
        .await?;
    Ok(())
}

/// Replaces the object `name` of `kind` with `object`, as `kubectl edit` does, and returns it as stored. The API server
/// refuses it with a conflict when its `metadata.resourceVersion` is no longer the live one, and names every unknown or
/// duplicate field. With `dry_run`, the server runs every check and stores nothing.
/// A Secret gets its masked values back from the live one, and returns masked.
pub async fn replace(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
    object: &Value,
    dry_run: bool,
) -> Result<Value, ConnectError> {
    // Without it the API server replaces whatever is live, which would overwrite a change made since the read.
    if !object["metadata"]["resourceVersion"].is_string() {
        return Err(ConnectError::Failed {
            message:
                "metadata.resourceVersion is missing: the app replaces only the version it read"
                    .into(),
        });
    }
    let object = if crate::secrets::is_secret(kind) {
        &crate::secrets::unmasked(client, namespace, name, object.clone()).await?
    } else {
        object
    };
    let namespace = kind.namespaced.then_some(namespace);
    let params = PostParams {
        dry_run,
        field_manager: Some("binnacle".into()),
    };
    let (mut parts, body) = Request::new(DynamicObject::url_path(&kind.resource, namespace))
        .replace(name, &params, serde_json::to_vec(object)?)?
        .into_parts();
    // PostParams has no field validation; the query already holds fieldManager.
    parts.uri = format!("{}&fieldValidation=Strict", parts.uri).parse()?;
    match client
        .request::<Value>(http::Request::from_parts(parts, body))
        .await
    {
        Err(kube::Error::Api(status)) if status.code == 409 => Err(ConnectError::Conflict {
            message: status.message,
        }),
        stored => Ok(crate::secrets::masked(kind, crate::detail::shown(stored?))),
    }
}

/// Sets the replicas of an object that serves the scale subresource, such as a Deployment or a StatefulSet.
pub async fn scale(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
    replicas: u32,
) -> Result<(), ConnectError> {
    let patch = json!({ "spec": { "replicas": replicas } });
    api(client, kind, namespace)
        .patch_scale(name, &PatchParams::default(), &Patch::Merge(&patch))
        .await?;
    Ok(())
}

/// Replaces the pods of a Deployment, StatefulSet or DaemonSet by its own rollout, as `kubectl rollout restart` does.
pub async fn restart(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
) -> Result<(), ConnectError> {
    let now = jiff::Timestamp::now().to_string();
    let patch = json!({ "spec": { "template": { "metadata": { "annotations": {
        "kubectl.kubernetes.io/restartedAt": now
    } } } } });
    api(client, kind, namespace)
        .patch(name, &PatchParams::default(), &Patch::Merge(&patch))
        .await?;
    Ok(())
}

/// Asks External Secrets Operator to refresh an ExternalSecret now. ESO refreshes when the hash of its labels and
/// annotations changes, so this sets the `force-sync` annotation its docs name to the current time (docs/api/externalsecret.md:
/// "kubectl annotate es my-es force-sync=$(date +%s) --overwrite"; pkg/controllers/externalsecret `shouldRefreshPeriodic`).
/// An ExternalSecret with `refreshPolicy: CreatedOnce` ignores it.
pub async fn force_sync(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
) -> Result<(), ConnectError> {
    let now = jiff::Timestamp::now().as_second().to_string();
    let patch = json!({ "metadata": { "annotations": { "force-sync": now } } });
    api(client, kind, namespace)
        .patch(name, &PatchParams::default(), &Patch::Merge(&patch))
        .await?;
    Ok(())
}

/// Marks the node unschedulable (cordon) or schedulable again (uncordon).
pub async fn cordon(client: &Client, node: &str, unschedulable: bool) -> Result<(), ConnectError> {
    let patch = json!({ "spec": { "unschedulable": unschedulable } });
    Api::<Node>::all(client.clone())
        .patch(node, &PatchParams::default(), &Patch::Merge(&patch))
        .await?;
    Ok(())
}

/// Whether a drain evicts the pod: its DaemonSet would put it back at once, and the kubelet owns a mirror pod.
fn evictable(pod: &Pod) -> bool {
    let daemon_set = pod
        .metadata
        .owner_references
        .iter()
        .flatten()
        .any(|owner| owner.kind == "DaemonSet" && owner.controller == Some(true));
    let mirror = pod
        .metadata
        .annotations
        .as_ref()
        .is_some_and(|annotations| annotations.contains_key("kubernetes.io/config.mirror"));
    !daemon_set && !mirror
}

/// Cordons the node, then evicts its pods but DaemonSet and mirror pods. The eviction API keeps PodDisruptionBudgets:
/// it refuses a pod their budget does not allow yet, and the kube client asks again with a growing backoff, so each
/// eviction gets until `patience` runs out.
// shortcut: returns once every eviction is accepted, not once the pods are gone; wait on them if the UI needs it.
pub async fn drain(client: &Client, node: &str, patience: Duration) -> Result<(), ConnectError> {
    cordon(client, node, true).await?;
    let on_node = ListParams::default().fields(&format!("spec.nodeName={node}"));
    let pods = Api::<Pod>::all(client.clone()).list(&on_node).await?.items;
    let give_up = tokio::time::Instant::now() + patience;
    let evictions = pods
        .iter()
        .filter(|pod| evictable(pod))
        .map(|pod| async move {
            let namespace = pod.metadata.namespace.as_deref().unwrap_or_default();
            let name = pod.metadata.name.as_deref().unwrap_or_default();
            let api = Api::<Pod>::namespaced(client.clone(), namespace);
            let blocked = Some(format!("{namespace}/{name}"));
            match tokio::time::timeout_at(give_up, api.evict(name, &EvictParams::default())).await {
                Ok(Ok(_)) => Ok(None),
                Ok(Err(kube::Error::Api(status))) if status.code == 404 => Ok(None),
                // The API refuses evictions in a namespace being deleted, which removes the pod anyway.
                Ok(Err(kube::Error::Api(status)))
                    if status
                        .details
                        .iter()
                        .flat_map(|details| &details.causes)
                        .any(|cause| cause.reason == "NamespaceTerminating") =>
                {
                    Ok(None)
                }
                Ok(Err(kube::Error::Api(status))) if status.code == 429 => Ok(blocked),
                Err(_) => Ok(blocked),
                Ok(Err(error)) => Err(ConnectError::from(error)),
            }
        });
    let blocked = futures::future::join_all(evictions)
        .await
        .into_iter()
        .filter_map(Result::transpose)
        .collect::<Result<Vec<_>, _>>()?;
    if blocked.is_empty() {
        return Ok(());
    }
    Err(ConnectError::Failed {
        message: format!(
            "a PodDisruptionBudget still blocks evicting {}; {node} stays cordoned",
            blocked.join(", ")
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pod(value: serde_json::Value) -> Pod {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn a_drain_leaves_daemon_set_and_mirror_pods() {
        assert!(evictable(&pod(json!({ "metadata": { "name": "web" } }))));
        let owned = |kind: &str| {
            pod(json!({ "metadata": { "name": "p", "ownerReferences": [
                { "apiVersion": "apps/v1", "kind": kind, "name": "o", "uid": "1", "controller": true }
            ] } }))
        };
        assert!(evictable(&owned("ReplicaSet")));
        assert!(!evictable(&owned("DaemonSet")));
        let mirror = pod(json!({ "metadata": { "name": "etcd",
            "annotations": { "kubernetes.io/config.mirror": "abc" } } }));
        assert!(!evictable(&mirror));
    }
}
