//! The full object and its events, read when its detail opens, with what the detail of a Node or a CronJob adds.
use kube::Client;
use kube::api::{Api, ListParams};
use kube::core::{ApiResource, DynamicObject, Resource};
use serde::Deserialize;
use serde_json::Value;

use crate::health::{Dates, Health, evaluate};
use crate::overview::{NodeCapacity, node_capacity};
use crate::provenance::{self, Confidence, Metadata, Provenance, Rule};
use crate::secrets::{is_secret, masked};
use crate::store::Column;
use crate::watch::table_request;
use crate::{ConnectError, Kind, argo, certmanager, eso, metrics, schedule, traefik};

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    /// Without `metadata.managedFields`, which no view shows.
    pub object: Value,
    /// As the lists evaluate it, from the object's row.
    pub health: Health,
    /// As the lists evaluate it, with the last field manager the lists leave out.
    pub provenance: Provenance,
    /// Newest first; None when RBAC denies the user a list of the events.
    pub events: Option<Vec<ObjectEvent>>,
    /// The pods on a Node or that a Deployment, StatefulSet, DaemonSet or ReplicaSet selects, the Jobs of a CronJob, the ExternalSecrets that read from a (Cluster)SecretStore, the
    /// CertificateRequests of a Certificate or the Certificates of an Issuer or ClusterIssuer, newest first; None when
    /// RBAC denies their list. Empty for the other kinds.
    pub children: Option<Vec<Child>>,
    /// Where a Secret of External Secrets Operator comes from: its ExternalSecret, then the store that one reads from.
    /// The store alone for an ExternalSecret; empty for other objects.
    pub upstream: Vec<Value>,
    /// When a CronJob runs next, RFC 3339; None for the other kinds, a suspended CronJob or a schedule it cannot read.
    pub next_run: Option<String>,
    /// The Argo CD Application that deployed the object, with medium or high confidence; None when the user cannot
    /// read it, or Argo CD did not deploy the object.
    pub argo_application: Option<ArgoApplication>,
    /// The cert-manager Certificate that issues a Secret, as its annotation names it; None for other objects, or when
    /// it is gone or RBAC denies reading it.
    pub certificate: Option<Value>,
    /// The hosts and paths of each route of a Traefik IngressRoute, in order, None for a rule they do not read; empty
    /// for other objects.
    pub routes: Vec<Option<traefik::Matched>>,
    /// The use, requests and pods of a Node against its allocatable; None for other kinds, or when the user may not
    /// list the pods of every namespace.
    pub node_capacity: Option<NodeCapacity>,
    /// The space used on a bound PersistentVolumeClaim or PersistentVolume; None for other kinds, while no running pod
    /// mounts it, for a volume the kubelet has no stats of, or when RBAC denies the pods or `nodes/proxy`.
    pub volume_usage: Option<metrics::VolumeUsage>,
}

/// An Argo CD Application and its sync policy, which says whether Argo CD reverts a change made on the cluster.
#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArgoApplication {
    pub namespace: String,
    pub name: String,
    /// Syncs when Git changes.
    pub automated: bool,
    /// Also syncs when the cluster drifts from Git, so it reverts a change made on the cluster.
    pub self_heal: bool,
    /// None unless one Git repository holds its manifests.
    pub source: Option<argo::Source>,
}

/// A pod on a Node or of a workload, a Job of a CronJob or an ExternalSecret of a store, as its list row shows it.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Child {
    pub namespace: String,
    pub name: String,
    pub created: String,
    /// The Status cell, such as Running or Complete, or the label of its health.
    pub status: String,
    pub health: Health,
}

#[derive(Debug, PartialEq, serde::Serialize)]
pub struct ObjectEvent {
    /// Normal or Warning.
    #[serde(rename = "type")]
    pub kind: String,
    pub reason: String,
    pub message: String,
    pub count: u64,
    /// When it last happened, RFC 3339.
    pub last: String,
}

/// The object `name` of `kind`, in `namespace` (empty for a cluster-scoped kind), and the events that involve it. The
/// custom provenance `rules` run before the built-in ones.
pub async fn read(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
    rules: &[Rule],
) -> Result<Detail, ConnectError> {
    let path = DynamicObject::url_path(&kind.resource, kind.namespaced.then_some(namespace));
    // One read returns the object and the row its health is evaluated from. A Secret is listed by name rather than
    // read, as `get` is the verb that reveals its values, which come back masked.
    let uri = if is_secret(kind) {
        format!("{path}?fieldSelector=metadata.name%3D{name}&includeObject=Object")
    } else {
        format!("{path}/{name}?includeObject=Object")
    };
    let mut read: Value = client.request(table_request(&uri)).await?;
    if certmanager::is_certificate(&kind.resource) {
        certmanager::add_validity(&mut read);
    }
    let (object, health) = object_and_health(&kind.resource.kind, read);
    if object.is_null() {
        return Err(ConnectError::Failed {
            message: format!("{} {name} not found", kind.resource.kind),
        });
    }
    let metadata = Metadata::deserialize(&object["metadata"]).unwrap_or_default();
    let provenance = provenance::evaluate(&metadata.facts(), rules);
    let argo_application = match &provenance.deployed_by {
        Some(owner)
            if owner.kind == "Argo CD"
                && owner.confidence != Confidence::Low
                && !owner.name.is_empty() =>
        {
            argo_application(client, &owner.name).await
        }
        _ => None,
    };
    let object = masked(kind, shown(object));
    let uid = object["metadata"]["uid"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    let events = ApiResource {
        group: String::new(),
        version: "v1".into(),
        api_version: "v1".into(),
        kind: "Event".into(),
        plural: "events".into(),
    };
    // The events of a cluster-scoped object land in the default namespace, so those are listed in every namespace.
    let events: Api<DynamicObject> = if namespace.is_empty() {
        Api::all_with(client.clone(), &events)
    } else {
        Api::namespaced_with(client.clone(), namespace, &events)
    };
    let events = match events
        .list(&ListParams::default().fields(&format!("involvedObject.uid={uid}")))
        .await
    {
        Err(kube::Error::Api(status)) if status.code == 403 => None,
        list => Some(summary(list?.items)),
    };
    let (children, next_run) = match (kind.resource.group.as_str(), kind.resource.kind.as_str()) {
        ("", "Node") => {
            let pods =
                format!("/api/v1/pods?fieldSelector=spec.nodeName%3D{name}&includeObject=Metadata");
            (rows(client, &pods, "Pod", |_| true).await?, None)
        }
        ("apps", "Deployment" | "StatefulSet" | "DaemonSet" | "ReplicaSet") => {
            match label_selector(&object["spec"]["selector"]) {
                Some(selector) => {
                    let selector =
                        form_urlencoded::byte_serialize(selector.as_bytes()).collect::<String>();
                    let pods = format!(
                        "/api/v1/namespaces/{namespace}/pods?labelSelector={selector}&includeObject=Metadata"
                    );
                    (rows(client, &pods, "Pod", |_| true).await?, None)
                }
                None => (Some(Vec::new()), None),
            }
        }
        ("batch", "CronJob") => {
            let jobs = format!("/apis/batch/v1/namespaces/{namespace}/jobs?includeObject=Metadata");
            let spec = &object["spec"];
            let next_run = (spec["suspend"] != true)
                .then(|| {
                    let schedule = spec["schedule"].as_str()?;
                    schedule::next_run(schedule, spec["timeZone"].as_str(), jiff::Timestamp::now())
                })
                .flatten()
                .map(|at| at.to_string());
            let owned = |object: &Value| {
                object["metadata"]["ownerReferences"]
                    .as_array()
                    .is_some_and(|owners| owners.iter().any(|owner| owner["uid"] == uid))
            };
            (rows(client, &jobs, "Job", owned).await?, next_run)
        }
        ("external-secrets.io", store @ ("SecretStore" | "ClusterSecretStore")) => {
            let version = &kind.resource.api_version;
            let external_secrets = if kind.namespaced {
                format!(
                    "/apis/{version}/namespaces/{namespace}/externalsecrets?includeObject=Object"
                )
            } else {
                format!("/apis/{version}/externalsecrets?includeObject=Object")
            };
            let reads = |object: &Value| eso::reads_from(object, store, name);
            (
                rows(client, &external_secrets, "ExternalSecret", reads).await?,
                None,
            )
        }
        (certmanager::GROUP, "Certificate") => {
            let path = DynamicObject::url_path(
                &certmanager::resource("CertificateRequest", "certificaterequests"),
                Some(namespace),
            );
            let requests = format!("{path}?includeObject=Metadata");
            let owned = |object: &Value| {
                object["metadata"]["ownerReferences"]
                    .as_array()
                    .is_some_and(|owners| owners.iter().any(|owner| owner["uid"] == uid))
            };
            let requests = rows(client, &requests, "CertificateRequest", owned).await?;
            (requests, None)
        }
        (certmanager::GROUP, issuer @ ("Issuer" | "ClusterIssuer")) => {
            let resource = certmanager::resource("Certificate", "certificates");
            let path =
                DynamicObject::url_path(&resource, (issuer == "Issuer").then_some(namespace));
            // The issuerRef is in the spec, which only the object holds.
            let certificates = format!("{path}?includeObject=Object");
            let issues = |object: &Value| {
                let issuer_ref = &object["spec"]["issuerRef"];
                issuer_ref["name"] == name
                    && issuer_ref["kind"].as_str().unwrap_or("Issuer") == issuer
                    && issuer_ref["group"].as_str().unwrap_or(certmanager::GROUP)
                        == certmanager::GROUP
            };
            (
                rows(client, &certificates, "Certificate", issues).await?,
                None,
            )
        }
        _ => (Some(Vec::new()), None),
    };
    let upstream = eso::upstream(client, &object).await;
    let certificate = match object["metadata"]["annotations"][certmanager::CERTIFICATE_NAME]
        .as_str()
    {
        Some(certificate) if is_secret(kind) => {
            let resource = certmanager::resource("Certificate", "certificates");
            let api = Api::<DynamicObject>::namespaced_with(client.clone(), namespace, &resource);
            match api.get(certificate).await {
                Err(kube::Error::Api(status)) if matches!(status.code, 403 | 404) => None,
                read => Some(shown(serde_json::to_value(read?)?)),
            }
        }
        _ => None,
    };
    let routes = if traefik::is_ingress_route(&kind.resource) {
        traefik::routes(&object)
    } else {
        Vec::new()
    };
    let node_capacity = match (kind.resource.group.as_str(), kind.resource.kind.as_str()) {
        ("", "Node") if children.is_some() => node_capacity(client, &object).await.ok(),
        _ => None,
    };
    let claim = match (kind.resource.group.as_str(), kind.resource.kind.as_str()) {
        ("", "PersistentVolumeClaim") => Some((namespace, name)),
        ("", "PersistentVolume") => {
            let claim = &object["spec"]["claimRef"];
            claim["namespace"].as_str().zip(claim["name"].as_str())
        }
        _ => None,
    };
    let volume_usage = match claim {
        Some((namespace, claim)) => metrics::volume(client, namespace, claim)
            .await
            .ok()
            .flatten(),
        None => None,
    };
    Ok(Detail {
        object,
        health,
        provenance,
        events,
        children,
        next_run,
        argo_application,
        upstream,
        certificate,
        routes,
        node_capacity,
        volume_usage,
    })
}

/// The Argo CD Application `app`, as the tracking id names it; None when the user cannot read it or it does not exist.
pub async fn argo_application(client: &Client, app: &str) -> Option<ArgoApplication> {
    let resource = argo::application();
    // The tracking id names an Application outside the Argo CD namespace `<namespace>_<name>`, and a name holds no `_`.
    let (api, name) = match app.split_once('_') {
        Some((namespace, name)) => (
            Api::namespaced_with(client.clone(), namespace, &resource),
            name,
        ),
        None => (
            Api::<DynamicObject>::all_with(client.clone(), &resource),
            app,
        ),
    };
    let list = api
        .list(&ListParams::default().fields(&format!("metadata.name={name}")))
        .await
        .ok()?;
    let found = list.items.into_iter().next()?;
    let (automated, self_heal) = argo::sync_policy(&found.data);
    Some(ArgoApplication {
        namespace: found.metadata.namespace.unwrap_or_default(),
        name: name.into(),
        automated,
        self_heal,
        source: argo::git_source(&found.data),
    })
}

/// The object of a one-row Table, and its health. A server that sends the object itself, as an aggregated API may,
/// gives no row and the default health.
fn object_and_health(kind: &str, mut read: Value) -> (Value, Health) {
    if read["kind"] != "Table" {
        return (read, Health::default());
    }
    let columns: Vec<Column> =
        serde_json::from_value(read["columnDefinitions"].take()).unwrap_or_default();
    let row = &mut read["rows"][0];
    let cells = row["cells"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let dates = Dates::of(&row["object"]["metadata"]);
    let health = evaluate(kind, &columns, cells, &dates);
    (row["object"].take(), health)
}

/// The rows of the `kind` list at `uri` whose object `keep` accepts; None when RBAC denies the list.
async fn rows(
    client: &Client,
    uri: &str,
    kind: &str,
    keep: impl Fn(&Value) -> bool,
) -> Result<Option<Vec<Child>>, ConnectError> {
    match client.request::<Value>(table_request(uri)).await {
        Err(kube::Error::Api(status)) if status.code == 403 => Ok(None),
        table => {
            let mut table = table?;
            if kind == "Certificate" {
                certmanager::add_validity(&mut table);
            }
            Ok(Some(children(kind, &table, keep)))
        }
    }
}

fn children(kind: &str, table: &Value, keep: impl Fn(&Value) -> bool) -> Vec<Child> {
    let columns: Vec<Column> =
        serde_json::from_value(table["columnDefinitions"].clone()).unwrap_or_default();
    let status = columns
        .iter()
        .position(|column| column.name == "Status" && column.priority == 0);
    let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
    let mut children: Vec<_> = table["rows"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .filter(|row| keep(&row["object"]))
        .map(|row| {
            let cells = row["cells"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default();
            let metadata = &row["object"]["metadata"];
            let health = evaluate(kind, &columns, cells, &Dates::of(metadata));
            Child {
                namespace: text(&metadata["namespace"]),
                name: text(&metadata["name"]),
                created: text(&metadata["creationTimestamp"]),
                status: match health.label {
                    Some(label) => label.into(),
                    None => status
                        .and_then(|index| cells.get(index))
                        .map(text)
                        .unwrap_or_default(),
                },
                health,
            }
        })
        .collect();
    // RFC 3339 times in UTC sort as text.
    children.sort_by(|a, b| b.created.cmp(&a.created));
    children
}

/// A LabelSelector as the `labelSelector` parameter writes it, such as `app=web,tier in (a,b),!legacy`; None for an
/// empty selector, which would match every pod, or an operator it does not know.
pub(crate) fn label_selector(selector: &Value) -> Option<String> {
    let labels = selector["matchLabels"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(key, value)| Some(format!("{key}={}", value.as_str()?)));
    let expressions = selector["matchExpressions"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|expression| {
            let key = expression["key"].as_str()?;
            let values = || {
                let values: Vec<_> = expression["values"]
                    .as_array()?
                    .iter()
                    .map(|value| value.as_str())
                    .collect::<Option<_>>()?;
                Some(values.join(","))
            };
            match expression["operator"].as_str()? {
                "In" => Some(format!("{key} in ({})", values()?)),
                "NotIn" => Some(format!("{key} notin ({})", values()?)),
                "Exists" => Some(key.to_owned()),
                "DoesNotExist" => Some(format!("!{key}")),
                _ => None,
            }
        });
    let parts: Vec<String> = labels.chain(expressions).collect::<Option<_>>()?;
    (!parts.is_empty()).then(|| parts.join(","))
}

/// The object without `metadata.managedFields`, which no view shows.
pub(crate) fn shown(mut object: Value) -> Value {
    if let Some(metadata) = object["metadata"].as_object_mut() {
        metadata.remove("managedFields");
    }
    object
}

/// The OpenAPI v3 document of the API group version of `kind`, which holds its schema, for the YAML editor.
pub async fn schema(client: &Client, kind: &Kind) -> Result<Value, ConnectError> {
    let resource = &kind.resource;
    let path = if resource.group.is_empty() {
        format!("/openapi/v3/api/{}", resource.version)
    } else {
        format!("/openapi/v3/apis/{}/{}", resource.group, resource.version)
    };
    Ok(client
        .request(http::Request::get(path).body(Vec::new())?)
        .await?)
}

fn summary(events: Vec<DynamicObject>) -> Vec<ObjectEvent> {
    let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
    let mut events: Vec<_> = events
        .into_iter()
        .map(|event| {
            let data = &event.data;
            // Events from the newer API carry their repeats in `series`.
            let series = &data["series"];
            let last = [
                &series["lastObservedTime"],
                &data["lastTimestamp"],
                &data["eventTime"],
                &data["firstTimestamp"],
            ]
            .into_iter()
            .find_map(Value::as_str);
            ObjectEvent {
                kind: text(&data["type"]),
                reason: text(&data["reason"]),
                message: text(&data["message"]),
                count: series["count"]
                    .as_u64()
                    .or(data["count"].as_u64())
                    .unwrap_or(1),
                last: last.unwrap_or_default().to_owned(),
            }
        })
        .collect();
    // RFC 3339 times in UTC sort as text.
    events.sort_by(|a, b| b.last.cmp(&a.last));
    events
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sums_up_the_events_newest_first() {
        let event = |value: Value| serde_json::from_value::<DynamicObject>(value).unwrap();
        let events = vec![
            event(json!({
                "apiVersion": "v1", "kind": "Event", "metadata": { "name": "a" },
                "type": "Normal", "reason": "Pulled", "message": "Image present",
                "lastTimestamp": "2026-11-20T10:00:00Z", "count": 3,
            })),
            event(json!({
                "apiVersion": "v1", "kind": "Event", "metadata": { "name": "b" },
                "type": "Warning", "reason": "BackOff", "message": "Back-off restarting",
                "eventTime": "2026-11-20T11:00:00.000000Z",
            })),
        ];

        assert_eq!(
            summary(events),
            [
                ObjectEvent {
                    kind: "Warning".into(),
                    reason: "BackOff".into(),
                    message: "Back-off restarting".into(),
                    count: 1,
                    last: "2026-11-20T11:00:00.000000Z".into(),
                },
                ObjectEvent {
                    kind: "Normal".into(),
                    reason: "Pulled".into(),
                    message: "Image present".into(),
                    count: 3,
                    last: "2026-11-20T10:00:00Z".into(),
                },
            ]
        );
    }

    #[test]
    fn writes_a_label_selector_with_its_expressions() {
        let selector = json!({
            "matchLabels": { "app": "web" },
            "matchExpressions": [
                { "key": "tier", "operator": "In", "values": ["a", "b"] },
                { "key": "env", "operator": "NotIn", "values": ["dev"] },
                { "key": "canary", "operator": "Exists" },
                { "key": "legacy", "operator": "DoesNotExist" },
            ],
        });
        assert_eq!(
            label_selector(&selector).as_deref(),
            Some("app=web,tier in (a,b),env notin (dev),canary,!legacy")
        );
        assert_eq!(label_selector(&json!({})), None);
        assert_eq!(
            label_selector(&json!({ "matchExpressions": [{ "key": "k", "operator": "Gt" }] })),
            None
        );
    }

    fn columns() -> Value {
        json!([
            { "name": "Name", "type": "string", "priority": 0 },
            { "name": "Status", "type": "string", "priority": 0 },
            { "name": "Completions", "type": "string", "priority": 0 },
            { "name": "Age", "type": "string", "priority": 0 },
        ])
    }

    #[test]
    fn evaluates_the_health_of_the_object_from_its_row() {
        let read = json!({
            "kind": "Table",
            "columnDefinitions": columns(),
            "rows": [{ "cells": ["j", "Failed", "0/1", "1d"], "object": { "kind": "Job", "metadata": { "name": "j" } } }],
        });
        let (object, health) = object_and_health("Job", read);
        assert_eq!(
            object,
            json!({ "kind": "Job", "metadata": { "name": "j" } })
        );
        assert_eq!(health.status, crate::health::Status::Failing);

        let plain = json!({ "kind": "NodeMetrics", "metadata": { "name": "n" } });
        assert_eq!(
            object_and_health("NodeMetrics", plain.clone()),
            (plain, Health::default())
        );
    }

    #[test]
    fn lists_the_owned_rows_newest_first() {
        let row = |name: &str, status: &str, created: &str, owner: &str| {
            json!({
                "cells": [name, status, "1/1", "1d"],
                "object": { "metadata": {
                    "name": name, "namespace": "apps", "creationTimestamp": created,
                    "ownerReferences": [{ "uid": owner }],
                } },
            })
        };
        let table = json!({
            "columnDefinitions": columns(),
            "rows": [
                row("reindex-1", "Complete", "2026-11-20T10:00:00Z", "cron"),
                row("reindex-2", "Failed", "2026-11-21T10:00:00Z", "cron"),
                row("other", "Complete", "2026-11-21T11:00:00Z", "someone-else"),
            ],
        });
        let owned = |object: &Value| object["metadata"]["ownerReferences"][0]["uid"] == "cron";
        let jobs = children("Job", &table, owned);
        let shown: Vec<_> = jobs
            .iter()
            .map(|job| (job.name.as_str(), job.status.as_str(), job.health.problem))
            .collect();
        assert_eq!(
            shown,
            [
                ("reindex-2", "Failed", true),
                ("reindex-1", "Complete", false)
            ]
        );
        assert_eq!(children("Job", &table, |_| true).len(), 3);
    }
}
