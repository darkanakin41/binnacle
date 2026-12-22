//! The cluster overview, health first: what is broken right now, with its cause and the next step, then the use
//! against capacity, the nodes and the heaviest namespaces and workloads. The use comes from the metrics API; without
//! it the overview still lists the unhealthy objects, the node pressure and the requests.
use std::collections::BTreeMap;

use futures::future::join_all;
use kube::Client;
use serde::de::{DeserializeOwned, IgnoredAny};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ConnectError;
use crate::health::Status;
use crate::list_metrics::quantity;
use crate::metrics::get;
use crate::snapshot::{CHECKED, list_pages};
use crate::store::{Column, nullable};

/// Memory use at which a container or a node is close to its limit.
const NEAR: f64 = 0.9;
/// How many namespaces and workloads the heaviest lists keep.
const HEAVIEST: usize = 5;
const PAGE_SIZE: u32 = 500;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    /// The unhealthy objects and the metric warnings, the worst first.
    pub concerns: Vec<Concern>,
    /// The objects of the checked kinds that are healthy.
    pub healthy: u64,
    /// Whether the metrics API answered; without it no `used` is set and the heaviest lists are empty.
    pub metrics: bool,
    pub cpu: Capacity,
    pub memory: Capacity,
    pub nodes: Vec<NodeUse>,
    pub namespaces: Vec<Heavy>,
    pub workloads: Vec<Heavy>,
    /// The lists that failed, each as a sentence that says why; what they hold is missing from the rest.
    pub failures: Vec<String>,
}

/// Something that needs attention: what is wrong, on which object, why, and what to do next.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Concern {
    pub status: Status,
    pub title: String,
    pub group: String,
    pub kind: String,
    /// Empty for a cluster-scoped object.
    pub namespace: String,
    pub name: String,
    pub cause: String,
    pub next: String,
    /// A warning read from the use, not from the object's status.
    pub from_metrics: bool,
}

/// CPU in cores, memory in bytes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct Capacity {
    pub used: Option<f64>,
    pub requested: f64,
    pub allocatable: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeUse {
    pub name: String,
    pub control_plane: bool,
    pub ready: bool,
    pub cpu: Capacity,
    pub memory: Capacity,
}

/// A namespace or a workload, such as `deploy/web`, with its use: CPU in cores, memory in bytes.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Heavy {
    pub name: String,
    pub cpu: f64,
    pub memory: f64,
}

/// The CPU, memory and pods of one node against its allocatable.
#[derive(Debug, PartialEq, Serialize)]
pub struct NodeCapacity {
    pub cpu: Capacity,
    pub memory: Capacity,
    /// The pods that run on it count as both used and requested.
    pub pods: Capacity,
}

/// The capacity of the node `node`, its object as the API server sends it: the requests of the pods that run on it,
/// and its use when the cluster serves the metrics API.
pub async fn node_capacity(client: &Client, node: &Value) -> Result<NodeCapacity, ConnectError> {
    let node: NodeItem = serde_json::from_value(node.clone())?;
    let name = &node.metadata.name;
    let pods: Vec<PodItem> = list(
        client,
        &format!("/api/v1/pods?fieldSelector=spec.nodeName%3D{name},status.phase!%3DSucceeded,status.phase!%3DFailed"),
    )
    .await?;
    let usage = served(
        get(
            client,
            &format!("/apis/metrics.k8s.io/v1beta1/nodes/{name}"),
        )
        .await,
    )?
    .map(|usage| serde_json::json!({ "items": [usage] }));
    Ok(capacity_of(&node, &pods, usage.as_ref()))
}

fn capacity_of(node: &NodeItem, pods: &[PodItem], node_metrics: Option<&Value>) -> NodeCapacity {
    let summary = summarize(std::slice::from_ref(node), pods, node_metrics, None);
    let running = pods.len() as f64;
    NodeCapacity {
        cpu: summary.cpu,
        memory: summary.memory,
        pods: Capacity {
            used: Some(running),
            requested: running,
            allocatable: node
                .status
                .allocatable
                .pods
                .as_deref()
                .and_then(quantity)
                .unwrap_or_default(),
        },
    }
}

/// Asks for every list together. One that fails is told in `failures` and leaves the others; when all of them fail, so
/// does the overview.
pub async fn overview(client: &Client) -> Result<Overview, ConnectError> {
    let [pods, nodes, others @ ..] = CHECKED;
    let (pods, nodes, others, node_metrics, pod_metrics) = futures::join!(
        check::<PodItem>(client, pods, "Object"),
        check::<NodeItem>(client, nodes, "Object"),
        join_all(others.map(|kind| check::<IgnoredAny>(client, kind, "Metadata"))),
        get(client, "/apis/metrics.k8s.io/v1beta1/nodes"),
        get(client, "/apis/metrics.k8s.io/v1beta1/pods"),
    );
    let mut failed = Vec::new();
    let mut read = keep(pods, "/api/v1/pods", &mut failed);
    let nodes = keep(nodes, "/api/v1/nodes", &mut failed);
    let mut concerns = std::mem::take(&mut read.concerns);
    let mut healthy = read.healthy + nodes.healthy;
    concerns.extend(nodes.concerns);
    for (other, (_, path)) in others.into_iter().zip(&CHECKED[2..]) {
        let other = keep(other, path, &mut failed);
        concerns.extend(other.concerns);
        healthy += other.healthy;
    }
    if failed.len() == CHECKED.len() {
        return Err(failed.swap_remove(0).1.into());
    }
    let mut failures: Vec<String> = failed
        .iter()
        .map(|(what, error)| failure(what, error))
        .collect();
    let mut metrics = |what: &str, list| {
        served(list).unwrap_or_else(|error| {
            failures.push(failure(what, &error));
            None
        })
    };
    let node_metrics = metrics("the use of the nodes", node_metrics);
    let pod_metrics = metrics("the use of the pods", pod_metrics);
    let running: Vec<PodItem> = read
        .items
        .into_iter()
        .filter(PodItem::holds_capacity)
        .collect();
    let mut overview = summarize(
        &nodes.items,
        &running,
        node_metrics.as_ref(),
        pod_metrics.as_ref(),
    );
    concerns.append(&mut overview.concerns);
    // Stable, so each kind keeps the order of its list within a status.
    concerns.sort_by_key(|concern| std::cmp::Reverse(concern.status));
    overview.concerns = concerns;
    overview.healthy = healthy;
    overview.failures = failures;
    Ok(overview)
}

/// What the list of a kind gives: its unhealthy objects, how many are healthy, and what `T` reads of each object.
struct Checked<T> {
    concerns: Vec<Concern>,
    healthy: u64,
    items: Vec<T>,
}

impl<T> Default for Checked<T> {
    fn default() -> Self {
        Self {
            concerns: Vec::new(),
            healthy: 0,
            items: Vec::new(),
        }
    }
}

/// Lists a kind of `CHECKED` once; it is empty when the cluster does not serve the kind.
async fn check<T: DeserializeOwned>(
    client: &Client,
    (id, path): (&str, &str),
    include: &str,
) -> Result<Checked<T>, kube::Error> {
    let (group, kind) = id.rsplit_once('/').unwrap_or(("", id));
    let mut checked = Checked::default();
    let mut unread = None;
    let listed = list_pages(client, kind, path, include, |page, mut sent| {
        for ((namespace, name, cells), health) in page.rows().zip(page.health(kind)) {
            if !health.problem {
                checked.healthy += 1;
                continue;
            }
            let reason = reason(page.columns(), cells);
            checked.concerns.push(Concern {
                status: health.status,
                title: format!("{kind} {reason}"),
                group: group.into(),
                kind: kind.into(),
                namespace: namespace.into(),
                name: name.into(),
                cause: cause(page.columns(), cells),
                next: next_step(kind, &reason).into(),
                from_metrics: false,
            });
        }
        for row in sent["rows"].as_array_mut().into_iter().flatten() {
            match serde_json::from_value(row["object"].take()) {
                Ok(item) => checked.items.push(item),
                Err(error) => unread = Some(error),
            }
        }
    })
    .await;
    match (listed, unread) {
        (Err(kube::Error::Api(status)), _) if status.is_not_found() => Ok(Checked::default()),
        (Err(error), _) => Err(error),
        (_, Some(error)) => Err(kube::Error::SerdeError(error)),
        _ => Ok(checked),
    }
}

/// What `listed` gives, or nothing after keeping why the list at `path` failed.
fn keep<T>(
    listed: Result<Checked<T>, kube::Error>,
    path: &str,
    failed: &mut Vec<(String, kube::Error)>,
) -> Checked<T> {
    listed.unwrap_or_else(|error| {
        let plural = path.rsplit('/').next().unwrap_or(path);
        failed.push((plural.into(), error));
        Checked::default()
    })
}

fn failure(what: &str, error: &kube::Error) -> String {
    match error {
        kube::Error::Api(status) if status.is_forbidden() => {
            format!("Not checked: you may not list {what}.")
        }
        kube::Error::Api(status) => format!("Not checked: {what}. {}", status.message),
        error => format!("Not checked: {what}. {error}"),
    }
}

/// The metrics API list, or None when the cluster does not serve it or the user may not read it.
fn served(list: Result<Value, kube::Error>) -> Result<Option<Value>, kube::Error> {
    match list {
        Err(kube::Error::Api(status))
            if status.is_not_found() || status.is_forbidden() || status.code == 503 =>
        {
            Ok(None)
        }
        list => Ok(Some(list?)),
    }
}

/// Every item of a list, a page at a time, keeping only the fields `T` reads.
async fn list<T: for<'de> Deserialize<'de> + Default>(
    client: &Client,
    path: &str,
) -> Result<Vec<T>, ConnectError> {
    let separator = if path.contains('?') { '&' } else { '?' };
    let (mut items, mut next) = (Vec::new(), String::new());
    loop {
        let page = get(
            client,
            &format!("{path}{separator}limit={PAGE_SIZE}&continue={next}"),
        )
        .await?;
        let page: List<T> = serde_json::from_value(page)?;
        items.extend(page.items);
        next = page.metadata.next;
        if next.is_empty() {
            return Ok(items);
        }
    }
}

/// The use, the capacity and the metric warnings from the nodes, the pods and the metrics API lists, when served.
fn summarize(
    nodes: &[NodeItem],
    pods: &[PodItem],
    node_metrics: Option<&Value>,
    pod_metrics: Option<&Value>,
) -> Overview {
    let mut concerns = Vec::new();
    let node_use: BTreeMap<&str, Amount> = node_metrics
        .and_then(|list| list["items"].as_array())
        .into_iter()
        .flatten()
        .filter_map(|item| Some((item["metadata"]["name"].as_str()?, amount(&item["usage"])?)))
        .collect();
    // By namespace, pod and container.
    let container_use: BTreeMap<(&str, &str, &str), Amount> = pod_metrics
        .and_then(|list| list["items"].as_array())
        .into_iter()
        .flatten()
        .flat_map(|item| {
            let (namespace, pod) = (&item["metadata"]["namespace"], &item["metadata"]["name"]);
            item["containers"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(move |container| {
                    let key = (
                        namespace.as_str()?,
                        pod.as_str()?,
                        container["name"].as_str()?,
                    );
                    Some((key, amount(&container["usage"])?))
                })
        })
        .collect();

    let mut requested: BTreeMap<&str, Amount> = BTreeMap::new();
    let (mut namespaces, mut workloads) = (BTreeMap::new(), BTreeMap::new());
    for pod in pods {
        let meta = &pod.metadata;
        let mut used = Amount::default();
        for container in &pod.spec.containers {
            let resources = &container.resources;
            if !pod.spec.node_name.is_empty() {
                let sum = requested.entry(&pod.spec.node_name).or_default();
                sum.cpu += resources.requests.cpu();
                sum.memory += resources.requests.memory();
            }
            let Some(use_) = container_use.get(&(&*meta.namespace, &*meta.name, &*container.name))
            else {
                continue;
            };
            used.cpu += use_.cpu;
            used.memory += use_.memory;
            let limit = resources.limits.memory();
            if limit > 0.0 && use_.memory >= NEAR * limit {
                concerns.push(Concern {
                    status: Status::Pending,
                    title: "Close to its memory limit".into(),
                    group: String::new(),
                    kind: "Pod".into(),
                    namespace: meta.namespace.clone(),
                    name: meta.name.clone(),
                    cause: format!(
                        "Container {} uses {} of its {} limit ({}%).",
                        container.name,
                        bytes(use_.memory),
                        bytes(limit),
                        percent(use_.memory, limit)
                    ),
                    next: "Raise its memory limit, or find what keeps growing: at the limit it is OOM killed.".into(),
                    from_metrics: true,
                });
            }
        }
        for (heavy, name) in [
            (&mut namespaces, meta.namespace.clone()),
            (
                &mut workloads,
                format!("{}/{}", meta.namespace, workload(meta)),
            ),
        ] {
            let sum: &mut Amount = heavy.entry(name).or_default();
            sum.cpu += used.cpu;
            sum.memory += used.memory;
        }
    }

    let mut node_list = Vec::new();
    for node in nodes {
        let name = node.metadata.name.as_str();
        let allocatable = &node.status.allocatable;
        let used = node_use.get(name);
        let asked = requested.get(name).copied().unwrap_or_default();
        let condition = |kind: &str| node.status.conditions.iter().find(|c| c.kind == kind);
        for (kind, what) in [
            ("MemoryPressure", "memory"),
            ("DiskPressure", "disk"),
            ("PIDPressure", "PID"),
        ] {
            if let Some(pressure) = condition(kind).filter(|c| c.status == "True") {
                concerns.push(node_concern(
                    name,
                    Status::Failing,
                    format!("Node under {what} pressure"),
                    pressure.message.clone(),
                    "The kubelet evicts pods to recover: move or stop the heaviest pods on it.",
                    false,
                ));
            }
        }
        let memory = allocatable.memory();
        if let Some(used) = used.filter(|used| memory > 0.0 && used.memory >= NEAR * memory)
            && condition("MemoryPressure").is_none_or(|c| c.status != "True")
        {
            concerns.push(node_concern(
                name,
                Status::Pending,
                "Node close to memory pressure".into(),
                format!(
                    "{}% of its {} allocatable memory used, {} left.",
                    percent(used.memory, memory),
                    bytes(memory),
                    bytes((memory - used.memory).max(0.0))
                ),
                "Move pods off it or give it more memory before the kubelet evicts pods.",
                true,
            ));
        }
        node_list.push(NodeUse {
            name: name.into(),
            control_plane: node.metadata.labels.keys().any(|label| {
                label == "node-role.kubernetes.io/control-plane"
                    || label == "node-role.kubernetes.io/master"
            }),
            ready: condition("Ready").is_some_and(|c| c.status == "True"),
            cpu: Capacity {
                used: used.map(|used| used.cpu),
                requested: asked.cpu,
                allocatable: allocatable.cpu(),
            },
            memory: Capacity {
                used: used.map(|used| used.memory),
                requested: asked.memory,
                allocatable: memory,
            },
        });
    }

    let metrics = node_metrics.is_some();
    let total = |pick: fn(&NodeUse) -> &Capacity| Capacity {
        used: metrics.then(|| node_list.iter().filter_map(|node| pick(node).used).sum()),
        requested: node_list.iter().map(|node| pick(node).requested).sum(),
        allocatable: node_list.iter().map(|node| pick(node).allocatable).sum(),
    };
    let heaviest = |all: BTreeMap<String, Amount>| -> Vec<Heavy> {
        if pod_metrics.is_none() {
            return Vec::new();
        }
        let mut all: Vec<Heavy> = all
            .into_iter()
            .map(|(name, sum)| Heavy {
                name,
                cpu: sum.cpu,
                memory: sum.memory,
            })
            .collect();
        all.sort_by(|a, b| b.memory.total_cmp(&a.memory));
        all.truncate(HEAVIEST);
        all
    };
    Overview {
        concerns,
        healthy: 0,
        metrics,
        cpu: total(|node| &node.cpu),
        memory: total(|node| &node.memory),
        namespaces: heaviest(namespaces),
        workloads: heaviest(workloads),
        failures: Vec::new(),
        nodes: node_list,
    }
}

fn node_concern(
    name: &str,
    status: Status,
    title: String,
    cause: String,
    next: &str,
    from_metrics: bool,
) -> Concern {
    Concern {
        status,
        title,
        group: String::new(),
        kind: "Node".into(),
        namespace: String::new(),
        name: name.into(),
        cause,
        next: next.into(),
        from_metrics,
    }
}

/// What a row says is wrong: its Status (or Argo CD Health Status) cell, else its Ready condition.
fn reason(columns: &[Column], cells: &[Value]) -> String {
    let text = |name: &str| cell(columns, cells, name);
    text("Status")
        .or_else(|| text("Health Status"))
        .map(|status| status.split(',').next().unwrap_or_default().to_owned())
        .or_else(|| {
            text("Ready").map(|ready| {
                if ready == "False" {
                    "not ready".into()
                } else {
                    format!("ready {ready}")
                }
            })
        })
        .unwrap_or_else(|| "unhealthy".into())
}

/// The other cells that tell why, such as `Ready 0/1, Restarts 4 (20s ago), Age 6m`.
fn cause(columns: &[Column], cells: &[Value]) -> String {
    ["Ready", "Restarts", "Sync Status", "Completions", "Age"]
        .into_iter()
        .filter_map(|name| Some(format!("{name} {}", cell(columns, cells, name)?)))
        .collect::<Vec<_>>()
        .join(", ")
}

fn cell(columns: &[Column], cells: &[Value], name: &str) -> Option<String> {
    let index = columns
        .iter()
        .position(|column| column.name == name && column.priority == 0)?;
    match cells.get(index)? {
        Value::String(text) if !text.is_empty() => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

/// What to do first about an unhealthy object, from the reason its status gives.
fn next_step(kind: &str, reason: &str) -> &'static str {
    match (kind, reason) {
        ("Pod", "CrashLoopBackOff" | "Error" | "OOMKilled") => {
            "Open it and read the logs of the last run, then its events."
        }
        ("Pod", "ImagePullBackOff" | "ErrImagePull" | "InvalidImageName") => {
            "Check the image name and tag, and the pull secret of the pod."
        }
        (_, "Pending") => "Open it and read its events to see what it waits for.",
        ("Node", _) => "Check the kubelet and the network of the node.",
        ("Application", _) => {
            "Open it and read which resources Argo CD reports as degraded or missing."
        }
        ("Certificate", _) => {
            "Open it and read the status of its CertificateRequest and challenges."
        }
        _ => "Open it and read its conditions and events.",
    }
}

/// The workload a pod belongs to, such as `deploy/web` for a pod of a ReplicaSet with a pod template hash.
fn workload(meta: &Meta) -> String {
    let Some(owner) = meta.owner_references.iter().find(|owner| owner.controller) else {
        return format!("pod/{}", meta.name);
    };
    let hash = meta
        .labels
        .get("pod-template-hash")
        .map(|hash| format!("-{hash}"));
    match owner.kind.as_str() {
        "ReplicaSet" => match hash.and_then(|hash| owner.name.strip_suffix(&hash)) {
            Some(deployment) => format!("deploy/{deployment}"),
            None => format!("rs/{}", owner.name),
        },
        "StatefulSet" => format!("sts/{}", owner.name),
        "DaemonSet" => format!("ds/{}", owner.name),
        "Job" => format!("job/{}", owner.name),
        kind => format!("{}/{}", kind.to_lowercase(), owner.name),
    }
}

fn percent(part: f64, whole: f64) -> u64 {
    (part / whole * 100.0).round() as u64
}

/// Bytes as src/metrics.ts formatMemory writes them, such as `540Mi` or `1.9Gi`.
fn bytes(value: f64) -> String {
    let (unit, size) = [("Gi", 30), ("Mi", 20), ("Ki", 10)]
        .into_iter()
        .map(|(unit, shift)| (unit, (1u64 << shift) as f64))
        .find(|(_, size)| value >= *size)
        .unwrap_or(("", 1.0));
    let scaled = (value / size * 10.0).round() / 10.0;
    format!("{scaled}{unit}")
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Amount {
    cpu: f64,
    memory: f64,
}

fn amount(usage: &Value) -> Option<Amount> {
    Some(Amount {
        cpu: quantity(usage["cpu"].as_str()?)?,
        memory: quantity(usage["memory"].as_str()?)?,
    })
}

#[derive(Deserialize)]
#[serde(bound(deserialize = "T: Deserialize<'de> + Default"))]
struct List<T> {
    #[serde(default)]
    metadata: ListMeta,
    #[serde(default, deserialize_with = "nullable")]
    items: Vec<T>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct ListMeta {
    #[serde(rename = "continue")]
    next: String,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Meta {
    namespace: String,
    name: String,
    #[serde(deserialize_with = "nullable")]
    labels: BTreeMap<String, String>,
    #[serde(deserialize_with = "nullable")]
    owner_references: Vec<Owner>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Owner {
    kind: String,
    name: String,
    controller: bool,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct PodItem {
    metadata: Meta,
    spec: PodSpec,
    status: PodStatus,
}

impl PodItem {
    /// A pod that ended gave back what it requested.
    fn holds_capacity(&self) -> bool {
        !matches!(self.status.phase.as_str(), "Succeeded" | "Failed")
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct PodStatus {
    phase: String,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct PodSpec {
    node_name: String,
    #[serde(deserialize_with = "nullable")]
    containers: Vec<Container>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Container {
    name: String,
    resources: Resources,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Resources {
    requests: Quantities,
    limits: Quantities,
}

/// The CPU and memory of a requests, limits or allocatable map; 0 for one that is not set.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Quantities {
    cpu: Option<String>,
    memory: Option<String>,
    /// Set in an allocatable map only.
    pods: Option<String>,
}

impl Quantities {
    fn cpu(&self) -> f64 {
        self.cpu.as_deref().and_then(quantity).unwrap_or_default()
    }

    fn memory(&self) -> f64 {
        self.memory
            .as_deref()
            .and_then(quantity)
            .unwrap_or_default()
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct NodeItem {
    metadata: Meta,
    status: NodeStatus,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct NodeStatus {
    allocatable: Quantities,
    #[serde(deserialize_with = "nullable")]
    conditions: Vec<Condition>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Condition {
    #[serde(rename = "type")]
    kind: String,
    status: String,
    message: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot::fake;
    use serde_json::json;

    /// A Table of pods or nodes, or an empty one, as the API server answers the lists of the overview.
    fn lists(uri: &str) -> Result<Value, u16> {
        let table = |columns: &[&str], rows: Value| {
            let columns: Vec<_> = columns
                .iter()
                .map(|name| json!({ "name": name, "type": "string" }))
                .collect();
            json!({ "kind": "Table", "columnDefinitions": columns, "rows": rows })
        };
        let pod = |name: &str, status: &str, phase: &str| {
            json!({ "cells": [name, "0/1", status, "9d"], "object": {
                "metadata": { "namespace": "apps", "name": name },
                "spec": { "nodeName": "n1", "containers": [{ "name": "c", "resources": { "requests": { "cpu": "1" } } }] },
                "status": { "phase": phase },
            } })
        };
        match uri.split('?').next().unwrap() {
            "/api/v1/pods" => Ok(table(
                &["Name", "Ready", "Status", "Age"],
                json!([
                    pod("web", "CrashLoopBackOff", "Running"),
                    pod("migrate", "Completed", "Succeeded"),
                ]),
            )),
            "/api/v1/nodes" => Ok(table(
                &["Name", "Status"],
                json!([{ "cells": ["n1", "Ready"], "object": {
                    "metadata": { "name": "n1" }, "status": { "allocatable": { "cpu": "4" } },
                } }]),
            )),
            uri if uri.contains("metrics.k8s.io") => Err(404),
            _ => Ok(table(&["Name"], json!([]))),
        }
    }

    #[tokio::test]
    async fn lists_everything_together_and_the_pods_once() {
        let (client, requests) = fake::server(lists);
        let overview = overview(&client).await.unwrap();
        let requests = requests.lock().unwrap();
        assert_eq!(requests.uris.len(), CHECKED.len() + 2, "{requests:?}");
        assert_eq!(requests.together, CHECKED.len() + 2);
        let pods = requests
            .uris
            .iter()
            .filter(|uri| uri.starts_with("/api/v1/pods"));
        assert_eq!(pods.count(), 1);
        assert_eq!((overview.concerns.len(), overview.healthy), (1, 2));
        // The pod that ended holds no capacity.
        assert_eq!(
            (overview.cpu.requested, overview.cpu.allocatable),
            (1.0, 4.0)
        );
        assert!(overview.failures.is_empty(), "{:?}", overview.failures);
    }

    #[tokio::test]
    async fn a_list_that_fails_leaves_the_others() {
        let (client, _) = fake::server(|uri| match uri.split('?').next().unwrap() {
            "/apis/batch/v1/jobs" => Err(403),
            "/api/v1/nodes" => Err(500),
            _ => lists(uri),
        });
        let overview = overview(&client).await.unwrap();
        assert_eq!(overview.concerns.len(), 1);
        assert_eq!(
            overview.failures,
            [
                "Not checked: nodes. refused",
                "Not checked: you may not list jobs."
            ]
        );
        let (client, _) = fake::server(|_| Err(500));
        assert!(super::overview(&client).await.is_err());
    }

    const MI: f64 = 1024.0 * 1024.0;

    fn node(name: &str, conditions: Value) -> NodeItem {
        serde_json::from_value(json!({
            "metadata": { "name": name, "labels": { "node-role.kubernetes.io/control-plane": "true" } },
            "status": { "allocatable": { "cpu": "4", "memory": "1000Mi", "pods": "110" }, "conditions": conditions },
        }))
        .unwrap()
    }

    fn pod(namespace: &str, name: &str, owner: Value, containers: Value) -> PodItem {
        serde_json::from_value(json!({
            "metadata": { "namespace": namespace, "name": name, "labels": { "pod-template-hash": "7d9f" }, "ownerReferences": owner },
            "spec": { "nodeName": "n1", "containers": containers },
        }))
        .unwrap()
    }

    fn pods() -> Vec<PodItem> {
        vec![
            pod(
                "apps",
                "web-7d9f-x",
                json!([{ "kind": "ReplicaSet", "name": "web-7d9f", "controller": true }]),
                json!([{ "name": "web", "resources": { "requests": { "cpu": "250m", "memory": "100Mi" }, "limits": { "memory": "200Mi" } } }]),
            ),
            pod(
                "db",
                "pg-0",
                json!([{ "kind": "StatefulSet", "name": "pg", "controller": true }]),
                json!([{ "name": "pg", "resources": { "requests": { "cpu": "1", "memory": "500Mi" } } }]),
            ),
        ]
    }

    fn metrics() -> (Value, Value) {
        (
            json!({ "items": [{ "metadata": { "name": "n1" }, "usage": { "cpu": "1500m", "memory": "950Mi" } }] }),
            json!({ "items": [
                { "metadata": { "namespace": "apps", "name": "web-7d9f-x" }, "containers": [{ "name": "web", "usage": { "cpu": "100m", "memory": "190Mi" } }] },
                { "metadata": { "namespace": "db", "name": "pg-0" }, "containers": [{ "name": "pg", "usage": { "cpu": "1200m", "memory": "400Mi" } }] },
            ] }),
        )
    }

    #[test]
    fn writes_bytes_as_the_frontend_does() {
        assert_eq!(bytes(540.0 * MI), "540Mi");
        assert_eq!(bytes(1.94 * 1024.0 * MI), "1.9Gi");
    }

    #[test]
    fn compares_use_and_requests_to_the_allocatable() {
        let (nodes, pods) = (metrics().0, metrics().1);
        let overview = summarize(
            &[node("n1", json!([{ "type": "Ready", "status": "True" }]))],
            &self::pods(),
            Some(&nodes),
            Some(&pods),
        );
        assert!(overview.metrics);
        assert_eq!(
            overview.cpu,
            Capacity {
                used: Some(1.5),
                requested: 1.25,
                allocatable: 4.0
            }
        );
        assert_eq!(overview.memory.requested, 600.0 * MI);
        let node = &overview.nodes[0];
        assert!(node.ready && node.control_plane);
        assert_eq!(node.memory.used, Some(950.0 * MI));
    }

    #[test]
    fn compares_the_use_requests_and_pods_of_one_node_to_its_allocatable() {
        let node = node("n1", json!([]));
        let capacity = capacity_of(&node, &pods(), Some(&metrics().0));
        assert_eq!(
            capacity.cpu,
            Capacity {
                used: Some(1.5),
                requested: 1.25,
                allocatable: 4.0
            }
        );
        assert_eq!(capacity.memory.requested, 600.0 * MI);
        assert_eq!(
            capacity.pods,
            Capacity {
                used: Some(2.0),
                requested: 2.0,
                allocatable: 110.0
            }
        );
        // Without the metrics API only the use is unknown.
        assert_eq!(capacity_of(&node, &pods(), None).memory.used, None);
    }

    #[test]
    fn ranks_namespaces_and_workloads_by_memory() {
        let (nodes, pods) = (metrics().0, metrics().1);
        let overview = summarize(&[], &self::pods(), Some(&nodes), Some(&pods));
        let names = |heavy: &[Heavy]| {
            heavy
                .iter()
                .map(|heavy| heavy.name.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(names(&overview.namespaces), ["db", "apps"]);
        assert_eq!(names(&overview.workloads), ["db/sts/pg", "apps/deploy/web"]);
        assert_eq!(overview.workloads[1].cpu, 0.1);
    }

    #[test]
    fn warns_of_a_container_near_its_memory_limit_and_a_node_near_pressure() {
        let (nodes, pods) = (metrics().0, metrics().1);
        let overview = summarize(
            &[node("n1", json!([]))],
            &self::pods(),
            Some(&nodes),
            Some(&pods),
        );
        let titles: Vec<_> = overview
            .concerns
            .iter()
            .map(|concern| (concern.title.as_str(), concern.name.as_str()))
            .collect();
        assert_eq!(
            titles,
            [
                ("Close to its memory limit", "web-7d9f-x"),
                ("Node close to memory pressure", "n1")
            ]
        );
        assert_eq!(
            overview.concerns[0].cause,
            "Container web uses 190Mi of its 200Mi limit (95%)."
        );
        assert_eq!(
            overview.concerns[1].cause,
            "95% of its 1000Mi allocatable memory used, 50Mi left."
        );
        assert!(overview.concerns.iter().all(|concern| concern.from_metrics));
    }

    #[test]
    fn without_metrics_keeps_the_requests_and_the_node_pressure() {
        let pressure = json!([{ "type": "MemoryPressure", "status": "True", "message": "kubelet has insufficient memory available" }]);
        let overview = summarize(&[node("n1", pressure)], &pods(), None, None);
        assert!(!overview.metrics);
        assert_eq!(overview.memory.used, None);
        assert_eq!(overview.memory.requested, 600.0 * MI);
        assert!(overview.namespaces.is_empty() && overview.workloads.is_empty());
        let concern = &overview.concerns[0];
        assert_eq!(
            (concern.title.as_str(), concern.status, concern.from_metrics),
            ("Node under memory pressure", Status::Failing, false)
        );
    }

    #[test]
    fn names_the_workload_of_a_pod() {
        let meta = |owner: Value, hash: &str| -> Meta {
            serde_json::from_value(json!({ "name": "p", "labels": { "pod-template-hash": hash }, "ownerReferences": owner })).unwrap()
        };
        let owner =
            |kind: &str, name: &str| json!([{ "kind": kind, "name": name, "controller": true }]);
        assert_eq!(
            workload(&meta(owner("ReplicaSet", "web-5c6b"), "5c6b")),
            "deploy/web"
        );
        assert_eq!(
            workload(&meta(owner("ReplicaSet", "web-5c6b"), "other")),
            "rs/web-5c6b"
        );
        assert_eq!(workload(&meta(owner("DaemonSet", "agent"), "")), "ds/agent");
        assert_eq!(workload(&meta(json!([]), "")), "pod/p");
    }

    #[test]
    fn a_crash_looping_pod_reads_its_reason_cause_and_next_step() {
        let columns: Vec<Column> = serde_json::from_value(json!([
            { "name": "Name", "type": "string" },
            { "name": "Ready", "type": "string" },
            { "name": "Status", "type": "string" },
            { "name": "Restarts", "type": "string" },
            { "name": "Age", "type": "string" },
        ]))
        .unwrap();
        let cells = [
            json!("crash"),
            json!("0/1"),
            json!("CrashLoopBackOff"),
            json!("4 (20s ago)"),
            json!("3m"),
        ];
        let reason = reason(&columns, &cells);
        assert_eq!(reason, "CrashLoopBackOff");
        assert_eq!(
            cause(&columns, &cells),
            "Ready 0/1, Restarts 4 (20s ago), Age 3m"
        );
        assert_eq!(
            next_step("Pod", &reason),
            "Open it and read the logs of the last run, then its events."
        );
    }
}
