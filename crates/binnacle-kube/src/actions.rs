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
/// What it owns goes too, as with `kubectl delete`: by default the API server keeps the pods of a Job.
pub async fn delete(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
) -> Result<(), ConnectError> {
    api(client, kind, namespace)
        .delete(name, &DeleteParams::background())
        .await?;
    Ok(())
}

/// The object a new object of `kind` starts from: its apiVersion and kind, an empty name, and `namespace` for a
/// namespaced kind.
pub fn template(kind: &Kind, namespace: &str) -> Value {
    let mut metadata = json!({ "name": "" });
    if kind.namespaced {
        metadata["namespace"] = json!(namespace);
    }
    json!({ "apiVersion": kind.resource.api_version, "kind": kind.resource.kind, "metadata": metadata })
}

/// Creates `object` as a new object of `kind`, field manager binnacle, in the namespace its metadata names. Unlike an
/// apply, it never changes an object that exists: the API server refuses a name already taken. It refuses an object of
/// another kind, and names every unknown or duplicate field. With `dry_run`, the server runs every check and stores nothing.
pub async fn create(
    client: &Client,
    kind: &Kind,
    object: &Value,
    dry_run: bool,
) -> Result<(), ConnectError> {
    let (api_version, name) = (&kind.resource.api_version, &kind.resource.kind);
    if object["apiVersion"] != api_version.as_str() || object["kind"] != name.as_str() {
        return Err(ConnectError::Failed {
            message: format!(
                "This list creates {name} objects: set apiVersion: {api_version} and kind: {name}"
            ),
        });
    }
    let namespace = object["metadata"]["namespace"].as_str().unwrap_or_default();
    if kind.namespaced && namespace.is_empty() {
        return Err(ConnectError::Failed {
            message: "metadata.namespace is missing".into(),
        });
    }
    let params = PostParams {
        dry_run,
        field_manager: Some("binnacle".into()),
    };
    let (mut parts, body) = Request::new(DynamicObject::url_path(
        &kind.resource,
        kind.namespaced.then_some(namespace),
    ))
    .create(&params, serde_json::to_vec(object)?)?
    .into_parts();
    // PostParams has no field validation; the query already holds fieldManager.
    parts.uri = format!("{}&fieldValidation=Strict", parts.uri).parse()?;
    client
        .request::<Value>(http::Request::from_parts(parts, body))
        .await?;
    Ok(())
}

/// Saves the edited `object` as the object `name` of `kind` with server-side apply, field manager binnacle, and returns it
/// as stored. The apply sends only what the edit changes and what binnacle applied before, so binnacle owns nothing
/// else; an edit that changes nothing sends nothing. The API server refuses it with a conflict when its `metadata.resourceVersion` is no longer the live one,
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
    let api = api(client, kind, namespace);
    let live = serde_json::to_value(api.get(name).await?)?;
    if *edited == crate::detail::shown(live.clone()) {
        return Ok(crate::secrets::masked(kind, crate::detail::shown(live)));
    }
    let params = PatchParams {
        dry_run,
        force,
        field_manager: Some("binnacle".into()),
        field_validation: Some(ValidationDirective::Strict),
    };
    let stored = match api
        .patch(name, &params, &Patch::Apply(configuration(&live, edited)))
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

/// The apply configuration of an edit of `live`: the identity of the object, its resourceVersion as the precondition, and
/// the fields of `edited` that differ from `live` or that binnacle applied before, which it keeps.
fn configuration(live: &Value, edited: &Value) -> Value {
    let entries = live["metadata"]["managedFields"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let sets: Vec<_> = entries
        .iter()
        .filter_map(|entry| entry["fieldsV1"].as_object())
        .collect();
    let owned = entries
        .iter()
        .find(|entry| {
            entry["manager"] == "binnacle"
                && entry["operation"] == "Apply"
                && entry.get("subresource").is_none()
        })
        .and_then(|entry| entry["fieldsV1"].as_object());
    let shown = crate::detail::shown(live.clone());
    let mut configuration = part(edited, Some(&shown), &sets, owned).unwrap_or_else(|| json!({}));
    configuration["apiVersion"] = edited["apiVersion"].clone();
    configuration["kind"] = edited["kind"].clone();
    for field in ["name", "namespace", "resourceVersion"] {
        if let Some(value) = edited["metadata"].get(field) {
            configuration["metadata"][field] = value.clone();
        }
    }
    configuration
}

/// The part of `edited` an apply sends: what differs from `live`, and what binnacle `owned`. `sets` are what each field
/// manager owns at this node, a FieldsV1 set, from which the merge keys of a list and whether a node is atomic come.
/// shortcut: a node no manager describes, such as a list no one set, goes whole, as atomic; read the schema of the
/// kind if that claims too much.
fn part(
    edited: &Value,
    live: Option<&Value>,
    sets: &[&Map<String, Value>],
    owned: Option<&Map<String, Value>>,
) -> Option<Value> {
    if owned.is_none() && live == Some(edited) {
        return None;
    }
    // An empty set owns the node whole: a scalar, an atomic map or an atomic list.
    if sets.is_empty() || sets.iter().any(|set| set.is_empty()) {
        return Some(edited.clone());
    }
    match edited {
        Value::Object(fields) => {
            let mut out = Map::new();
            for (key, value) in fields {
                let field = format!("f:{key}");
                let sets: Vec<_> = sets
                    .iter()
                    .filter_map(|set| set.get(&field)?.as_object())
                    .collect();
                let owned = owned.and_then(|owned| owned.get(&field)?.as_object());
                if let Some(value) = part(value, live.and_then(|live| live.get(key)), &sets, owned)
                {
                    out.insert(key.clone(), value);
                }
            }
            (!out.is_empty() || owned.is_some()).then_some(Value::Object(out))
        }
        Value::Array(items) => {
            // A list with merge keys names each item by them, as `k:{"name":"web"}`; a set list goes whole.
            let Some(names) = sets
                .iter()
                .flat_map(|set| set.keys())
                .find_map(|key| list_key(key))
                .map(|key| key.keys().cloned().collect::<Vec<_>>())
            else {
                return Some(edited.clone());
            };
            let mut out = Vec::new();
            for item in items {
                let id: Map<String, Value> = names
                    .iter()
                    .filter_map(|name| Some((name.clone(), item.get(name)?.clone())))
                    .collect();
                if id.len() < names.len() {
                    return Some(edited.clone());
                }
                let sets: Vec<_> = sets.iter().filter_map(|set| item_set(set, &id)).collect();
                let live = live.and_then(Value::as_array).and_then(|list| {
                    list.iter()
                        .find(|live| id.iter().all(|(key, value)| live.get(key) == Some(value)))
                });
                match part(
                    item,
                    live,
                    &sets,
                    owned.and_then(|owned| item_set(owned, &id)),
                ) {
                    Some(Value::Object(mut fields)) => {
                        fields.extend(id);
                        out.push(Value::Object(fields));
                    }
                    Some(whole) => out.push(whole),
                    None => {}
                }
            }
            (!out.is_empty() || owned.is_some()).then_some(Value::Array(out))
        }
        _ => Some(edited.clone()),
    }
}

/// The set of the list item `id` names in the FieldsV1 set of a list.
fn item_set<'a>(
    set: &'a Map<String, Value>,
    id: &Map<String, Value>,
) -> Option<&'a Map<String, Value>> {
    set.iter()
        .find(|(key, _)| list_key(key).as_ref() == Some(id))
        .and_then(|(_, entry)| entry.as_object())
}

/// The merge keys of a list item in a FieldsV1 set, such as `{"name": "web"}` from `k:{"name":"web"}`.
fn list_key(key: &str) -> Option<Map<String, Value>> {
    serde_json::from_str(key.strip_prefix("k:")?).ok()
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

/// Creates a Job from the template of the CronJob `name` now, as `kubectl create job --from` does, and returns it. The
/// CronJob owns it, so its history limits clean it up. A suspended CronJob runs too.
pub async fn run_cron_job(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
) -> Result<Value, ConnectError> {
    let cron_job = serde_json::to_value(api(client, kind, namespace).get(name).await?)?;
    let job = manual_job(&cron_job, jiff::Timestamp::now().as_second());
    let request = Request::new(format!("/apis/batch/v1/namespaces/{namespace}/jobs")).create(
        &PostParams {
            dry_run: false,
            field_manager: Some("binnacle".into()),
        },
        serde_json::to_vec(&job)?,
    )?;
    Ok(client.request(request).await?)
}

/// The Job a manual run of `cron_job` creates at `now`, in Unix seconds.
fn manual_job(cron_job: &Value, now: i64) -> Value {
    let name = cron_job["metadata"]["name"].as_str().unwrap_or_default();
    let suffix = format!("-manual-{now}");
    // The pods carry the name of their Job in a label, which holds 63 characters. Kubernetes names are ASCII.
    let kept = &name[..name.len().min(63 - suffix.len())];
    let template = &cron_job["spec"]["jobTemplate"];
    let mut metadata = json!({
        "name": format!("{}{suffix}", kept.trim_end_matches(['-', '.'])),
        "namespace": cron_job["metadata"]["namespace"],
        // Without blockOwnerDeletion, which needs a right on the finalizers of the CronJob on some clusters.
        "ownerReferences": [{
            "apiVersion": "batch/v1",
            "kind": "CronJob",
            "name": name,
            "uid": cron_job["metadata"]["uid"],
            "controller": true,
        }],
        "annotations": template["metadata"]["annotations"],
        "labels": template["metadata"]["labels"],
    });
    metadata["annotations"]["cronjob.kubernetes.io/instantiate"] = json!("manual");
    json!({ "apiVersion": "batch/v1", "kind": "Job", "metadata": metadata, "spec": template["spec"] })
}

/// Has the CronJob `name` start no run on its schedule, or start them again. A run in progress goes on.
pub async fn suspend(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
    suspended: bool,
) -> Result<(), ConnectError> {
    let patch = json!({ "spec": { "suspend": suspended } });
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
    use kube::client::Body;

    /// The API server keeps the pods of a deleted Job unless the request says otherwise.
    #[tokio::test]
    async fn a_delete_takes_what_the_object_owns() {
        let (sent, mut received) = futures::channel::mpsc::unbounded();
        let service = tower::service_fn(move |request: http::Request<Body>| {
            let sent = sent.clone();
            async move {
                let body = request.into_body().collect_bytes().await?;
                sent.unbounded_send(serde_json::from_slice::<Value>(&body).unwrap())
                    .unwrap();
                let status = json!({ "kind": "Status", "apiVersion": "v1", "status": "Success" });
                Ok::<_, kube::Error>(http::Response::new(Body::from(
                    status.to_string().into_bytes(),
                )))
            }
        });
        let job = Kind {
            resource: kube::core::ApiResource::erase::<k8s_openapi::api::batch::v1::Job>(&()),
            namespaced: true,
        };
        delete(&Client::new(service, "default"), &job, "shop", "migrate")
            .await
            .unwrap();
        let body = received.try_recv().unwrap();
        assert_eq!(body["propagationPolicy"], "Background");
    }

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

    fn deployment(image: &str, port: u16, labels: Value, args: Value) -> Value {
        json!({ "apiVersion": "apps/v1", "kind": "Deployment",
            "metadata": { "name": "web", "namespace": "apps", "resourceVersion": "7", "uid": "u" },
            "spec": { "replicas": 1, "selector": { "matchLabels": labels }, "template": { "spec": { "containers": [
                { "name": "side", "image": "side:1" },
                { "name": "web", "image": image, "args": args, "ports": [{ "containerPort": port, "protocol": "TCP" }] }
            ] } } } })
    }

    fn with_managers(mut object: Value, binnacle: Option<Value>) -> Value {
        let container = json!({ ".": {}, "f:name": {}, "f:image": {}, "f:args": {},
            "f:ports": { "k:{\"containerPort\":80,\"protocol\":\"TCP\"}": { ".": {}, "f:containerPort": {}, "f:protocol": {} } } });
        let mut entries = vec![
            json!({ "manager": "helm", "operation": "Update", "fieldsV1": { "f:spec": {
            "f:replicas": {}, "f:selector": {},
            "f:template": { "f:spec": { "f:containers": {
                "k:{\"name\":\"side\"}": container, "k:{\"name\":\"web\"}": container } } } } } }),
        ];
        if let Some(fields) = binnacle {
            entries
                .push(json!({ "manager": "binnacle", "operation": "Apply", "fieldsV1": fields }));
        }
        object["metadata"]["managedFields"] = json!(entries);
        object
    }

    #[test]
    fn an_apply_sends_the_identity_and_the_changed_item_of_a_keyed_list_with_its_keys() {
        let live = with_managers(
            deployment("web:1", 80, json!({ "app": "web" }), json!(["-v"])),
            None,
        );
        let edited = deployment("web:2", 80, json!({ "app": "web" }), json!(["-v"]));
        assert_eq!(
            configuration(&live, &edited),
            json!({ "apiVersion": "apps/v1", "kind": "Deployment",
                "metadata": { "name": "web", "namespace": "apps", "resourceVersion": "7" },
                "spec": { "template": { "spec": { "containers": [{ "name": "web", "image": "web:2" }] } } } })
        );
    }

    #[test]
    fn an_atomic_list_or_map_goes_whole_and_a_new_item_whole() {
        let live = with_managers(
            deployment(
                "web:1",
                80,
                json!({ "app": "web", "tier": "front" }),
                json!(["-v"]),
            ),
            None,
        );
        let edited = deployment(
            "web:1",
            80,
            json!({ "app": "web", "tier": "back" }),
            json!(["-v", "-q"]),
        );
        let sent = configuration(&live, &edited);
        assert_eq!(
            sent["spec"]["selector"],
            json!({ "matchLabels": { "app": "web", "tier": "back" } })
        );
        assert_eq!(
            sent["spec"]["template"]["spec"]["containers"],
            json!([{ "name": "web", "args": ["-v", "-q"] }])
        );
        let edited = deployment(
            "web:1",
            8080,
            json!({ "app": "web", "tier": "front" }),
            json!(["-v"]),
        );
        assert_eq!(
            configuration(&live, &edited)["spec"]["template"]["spec"]["containers"],
            json!([{ "name": "web", "ports": [{ "containerPort": 8080, "protocol": "TCP" }] }])
        );
    }

    #[test]
    fn an_apply_keeps_what_binnacle_applied_before() {
        let owned = json!({ "f:metadata": { "f:labels": { "f:edited": {} } } });
        let mut read = deployment("web:1", 80, json!({ "app": "web" }), json!(["-v"]));
        read["metadata"]["labels"] = json!({ "edited": "yes", "team": "a" });
        let live = with_managers(read.clone(), Some(owned));
        let mut edited = read.clone();
        edited["spec"]["replicas"] = json!(2);
        let sent = configuration(&live, &edited);
        assert_eq!(sent["metadata"]["labels"], json!({ "edited": "yes" }));
        assert_eq!(sent["spec"], json!({ "replicas": 2 }));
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

    #[test]
    fn a_manual_job_is_owned_by_its_cron_job_and_its_name_fits_a_label() {
        let cron_job = |name: &str| {
            json!({ "metadata": { "name": name, "namespace": "shop", "uid": "u" }, "spec": { "jobTemplate": {
                "metadata": { "labels": { "app": "backup" } },
                "spec": { "backoffLimit": 1, "template": { "spec": { "containers": [{ "name": "main" }] } } },
            } } })
        };
        let job = manual_job(&cron_job("backup"), 1_766_400_000);
        assert_eq!(
            job,
            json!({ "apiVersion": "batch/v1", "kind": "Job",
                "metadata": {
                    "name": "backup-manual-1766400000", "namespace": "shop",
                    "labels": { "app": "backup" },
                    "annotations": { "cronjob.kubernetes.io/instantiate": "manual" },
                    "ownerReferences": [{ "apiVersion": "batch/v1", "kind": "CronJob", "name": "backup", "uid": "u", "controller": true }],
                },
                "spec": { "backoffLimit": 1, "template": { "spec": { "containers": [{ "name": "main" }] } } } })
        );
        let long = format!("{}.{}", "a".repeat(44), "b".repeat(7));
        let job = manual_job(&cron_job(&long), 1_766_400_000);
        let name = job["metadata"]["name"].as_str().unwrap();
        assert_eq!(name, format!("{}-manual-1766400000", "a".repeat(44)));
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
