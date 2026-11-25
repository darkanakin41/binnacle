//! The write actions on one object. The app confirms each one before it calls them.
use std::time::Duration;

use k8s_openapi::api::core::v1::{Node, Pod};
use kube::Client;
use kube::api::{
    Api, DeleteParams, EvictParams, ListParams, Patch, PatchParams, PostParams, ValidationDirective,
};
use kube::core::{DynamicObject, Request, Resource};
use serde_json::{Map, Value, json};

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

/// Saves the edited `object` as the object `name` of `kind` with server-side apply, field manager binnacle, and returns it
/// as stored. The API server refuses it with a conflict when its `metadata.resourceVersion` is no longer the live one,
/// with a field conflict when it changes a field another field manager owns, unless `force` takes that field, and names
/// every unknown or duplicate field. With `dry_run`, the server runs every check and stores nothing.
/// A Secret gets its masked values back from the live one, and returns masked.
pub async fn apply(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
    object: &Value,
    force: bool,
    dry_run: bool,
) -> Result<Value, ConnectError> {
    // Without it the API server writes over whatever is live, which would overwrite a change made since the read.
    if !object["metadata"]["resourceVersion"].is_string() {
        return Err(ConnectError::Failed {
            message: "metadata.resourceVersion is missing: the app saves only the version it read"
                .into(),
        });
    }
    let edited = if crate::secrets::is_secret(kind) {
        &crate::secrets::unmasked(client, namespace, name, object.clone()).await?
    } else {
        object
    };
    let params = PatchParams {
        dry_run,
        force,
        field_manager: Some("binnacle".into()),
        field_validation: Some(ValidationDirective::Strict),
    };
    let stored = match api(client, kind, namespace)
        .patch(name, &params, &Patch::Apply(edited))
        .await
    {
        Err(kube::Error::Api(status)) if status.code == 409 => {
            let fields = field_conflicts(&status);
            return Err(if fields.is_empty() {
                ConnectError::Conflict {
                    message: status.message,
                }
            } else {
                ConnectError::FieldConflict {
                    message: status.message,
                    fields,
                }
            });
        }
        stored => crate::detail::shown(serde_json::to_value(stored?)?),
    };
    if !keeps_removed(&stored, edited) {
        return Ok(crate::secrets::masked(kind, stored));
    }
    // Apply removes a deleted field only when no other manager owns it; the replace removes the rest. A dry run stored
    // nothing, so its replace checks against the version read.
    let mut object = object.clone();
    if !dry_run {
        object["metadata"]["resourceVersion"] = stored["metadata"]["resourceVersion"].clone();
    }
    replace(client, kind, namespace, name, &object, dry_run).await
}

/// The fields a refused apply changes that other field managers own, from causes such as
/// `conflict with "kubectl-client-side-apply" using v1` on `.data.key`.
fn field_conflicts(status: &kube::core::Status) -> Vec<ForeignField> {
    status
        .details
        .iter()
        .flat_map(|details| &details.causes)
        .filter(|cause| cause.reason == "FieldManagerConflict")
        .map(|cause| ForeignField {
            field: cause.field.trim_start_matches('.').into(),
            manager: cause
                .message
                .split('"')
                .nth(1)
                .unwrap_or(&cause.message)
                .into(),
        })
        .collect()
}

/// Whether `stored` holds a map key or a list item that `edited` lacks, such as a deleted field another manager owns.
/// shortcut: compares list items by index, so a reordered list also counts; that costs only a replace.
fn keeps_removed(stored: &Value, edited: &Value) -> bool {
    match (stored, edited) {
        (Value::Object(stored), Value::Object(edited)) => stored.iter().any(|(key, value)| {
            edited
                .get(key)
                .is_none_or(|edited| keeps_removed(value, edited))
        }),
        (Value::Array(stored), Value::Array(edited)) => {
            stored.len() > edited.len()
                || stored.iter().zip(edited).any(|(a, b)| keeps_removed(a, b))
        }
        _ => false,
    }
}

/// Replaces the object `name` of `kind` with `object`, as `kubectl edit` does, and returns it as stored. The API server
/// refuses it with a conflict when its `metadata.resourceVersion` is no longer the live one, and names every unknown or
/// duplicate field. With `dry_run`, the server runs every check and stores nothing.
/// A Secret gets its masked values back from the live one, and returns masked.
async fn replace(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
    object: &Value,
    dry_run: bool,
) -> Result<Value, ConnectError> {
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

fn item(list: Option<&Value>, is: impl Fn(&&Value) -> bool) -> Option<&Value> {
    list?.as_array()?.iter().find(is)
}

/// A field an edit changes that another field manager owns, so that manager may set it back.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ForeignField {
    /// Its path, such as `spec.containers[web].resources.limits.memory`.
    pub field: String,
    pub manager: String,
}

/// The fields `edited` changes in the live object `name` of `kind` that a field manager other than binnacle owns.
/// A Secret gets its masked values back first, so only the keys the user changed count.
pub async fn foreign_fields(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
    edited: &Value,
) -> Result<Vec<ForeignField>, ConnectError> {
    let live = serde_json::to_value(api(client, kind, namespace).get(name).await?)?;
    let edited = if crate::secrets::is_secret(kind) {
        &crate::secrets::unmasked(client, namespace, name, edited.clone()).await?
    } else {
        edited
    };
    Ok(owned_by_others(&live, edited))
}

fn owned_by_others(live: &Value, edited: &Value) -> Vec<ForeignField> {
    let mut found = Vec::new();
    for entry in live["metadata"]["managedFields"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let manager = entry["manager"].as_str().unwrap_or_default();
        let Some(fields) = entry["fieldsV1"].as_object() else {
            continue;
        };
        if manager == "binnacle" {
            continue;
        }
        let mut paths = Vec::new();
        changed_in(fields, Some(live), Some(edited), "", &mut paths);
        found.extend(paths.into_iter().map(|field| ForeignField {
            field,
            manager: manager.into(),
        }));
    }
    found
}

/// Pushes to `out` the paths of the `fields` (a FieldsV1 set) where `a` and `b` differ. A list item is found by its
/// `k:` keys or its `v:` value, so a reordered list changes nothing.
fn changed_in(
    fields: &Map<String, Value>,
    a: Option<&Value>,
    b: Option<&Value>,
    path: &str,
    out: &mut Vec<String>,
) {
    if a == b {
        return;
    }
    // An empty set owns the value itself; "." owns a list item or map that is there, so adding or removing it counts.
    if fields.is_empty() || (fields.contains_key(".") && (a.is_none() || b.is_none())) {
        out.push(path.into());
        return;
    }
    for (key, child) in fields {
        let Some(child) = child.as_object() else {
            continue;
        };
        if let Some(field) = key.strip_prefix("f:") {
            let at = if path.is_empty() {
                field.to_string()
            } else {
                format!("{path}.{field}")
            };
            let (a, b) = (a.and_then(|a| a.get(field)), b.and_then(|b| b.get(field)));
            changed_in(child, a, b, &at, out);
            continue;
        }
        let (by_keys, pattern) = match key.split_once(':') {
            Some(("k", json)) => (true, json),
            Some(("v", json)) => (false, json),
            _ => continue,
        };
        let Ok(pattern) = serde_json::from_str::<Value>(pattern) else {
            continue;
        };
        let is = |item: &&Value| match (by_keys, pattern.as_object()) {
            (true, Some(keys)) => keys.iter().all(|(key, value)| item.get(key) == Some(value)),
            _ => **item == pattern,
        };
        // A one-key item shows its key value and a set item its value, such as containers[web] or args[-v].
        let shown = match pattern.as_object() {
            Some(keys) if keys.len() == 1 => keys.values().next().unwrap(),
            _ => &pattern,
        };
        let label = shown.as_str().map_or(shown.to_string(), str::to_string);
        let (a, b) = (item(a, is), item(b, is));
        changed_in(child, a, b, &format!("{path}[{label}]"), out);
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

    fn managed(manager: &str, fields: Value, object: Value) -> Value {
        let mut object = object;
        object["metadata"]["managedFields"] = json!([{ "manager": manager, "operation": "Update", "fieldsType": "FieldsV1", "fieldsV1": fields }]);
        object
    }

    fn foreign(field: &str, manager: &str) -> ForeignField {
        ForeignField {
            field: field.into(),
            manager: manager.into(),
        }
    }

    #[test]
    fn a_changed_or_removed_field_of_another_manager_is_foreign() {
        let live = managed(
            "kubectl",
            json!({ "f:data": { ".": {}, "f:a": {}, "f:b": {}, "f:c": {} } }),
            json!({ "metadata": { "name": "m" }, "data": { "a": "1", "b": "2", "c": "3" } }),
        );
        let edited =
            json!({ "metadata": { "name": "m" }, "data": { "a": "1", "b": "two", "d": "4" } });
        assert_eq!(
            owned_by_others(&live, &edited),
            [foreign("data.b", "kubectl"), foreign("data.c", "kubectl")]
        );
        let unchanged =
            json!({ "metadata": { "name": "m" }, "data": { "a": "1", "b": "2", "c": "3" } });
        assert_eq!(owned_by_others(&live, &unchanged), []);
    }

    #[test]
    fn fields_binnacle_owns_are_not_foreign() {
        let live = managed(
            "binnacle",
            json!({ "f:data": { "f:a": {} } }),
            json!({ "data": { "a": "1" } }),
        );
        assert_eq!(owned_by_others(&live, &json!({ "data": { "a": "2" } })), []);
    }

    #[test]
    fn a_list_item_is_found_by_its_key_and_a_set_item_by_its_value() {
        let fields = json!({ "f:spec": { "f:containers": {
            "k:{\"name\":\"web\"}": { ".": {}, "f:name": {}, "f:resources": { "f:limits": { "f:memory": {} } } }
        }, "f:args": { "v:\"-v\"": {} } } });
        let pod = |memory: &str, args: Value| {
            json!({ "spec": { "args": args, "containers": [
                { "name": "side", "image": "x" },
                { "name": "web", "resources": { "limits": { "memory": memory } } }
            ] } })
        };
        let live = managed("argocd-controller", fields, pod("1Gi", json!(["-v", "-q"])));
        assert_eq!(
            owned_by_others(&live, &pod("2Gi", json!(["-q", "-v"]))),
            [foreign(
                "spec.containers[web].resources.limits.memory",
                "argocd-controller"
            )]
        );
        assert_eq!(
            owned_by_others(&live, &pod("1Gi", json!(["-q"]))),
            [foreign("spec.args[-v]", "argocd-controller")]
        );
    }

    #[test]
    fn a_key_or_a_list_item_the_edit_lacks_is_kept() {
        let edited = json!({ "metadata": { "resourceVersion": "2", "labels": { "a": "1" } },
            "spec": { "ports": [{ "port": 80 }] } });
        let mut stored = edited.clone();
        stored["metadata"]["resourceVersion"] = json!("3");
        assert!(!keeps_removed(&stored, &edited));
        stored["metadata"]["labels"]["b"] = json!("2");
        assert!(keeps_removed(&stored, &edited));
        let mut stored = edited.clone();
        stored["spec"]["ports"] = json!([{ "port": 80 }, { "port": 443 }]);
        assert!(keeps_removed(&stored, &edited));
    }

    #[test]
    fn a_field_conflict_names_the_field_and_its_manager() {
        let status: kube::core::Status = serde_json::from_value(json!({
            "code": 409, "reason": "Conflict", "message": "Apply failed with 1 conflict",
            "details": { "causes": [{ "reason": "FieldManagerConflict",
                "message": "conflict with \"kubectl-client-side-apply\" using v1", "field": ".data.key" }] }
        }))
        .unwrap();
        assert_eq!(
            field_conflicts(&status),
            [foreign("data.key", "kubectl-client-side-apply")]
        );
    }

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
