//! The cluster overview, health first: what is broken right now, by workload, with its cause and the next step, then the use
//! against capacity, the nodes and the heaviest namespaces and workloads. The use comes from the metrics API; without
//! it the overview still lists the unhealthy objects, the node pressure and the requests.
use std::collections::BTreeMap;

use futures::future::join_all;
use jiff::Timestamp;
use kube::Client;
use serde::de::{DeserializeOwned, IgnoredAny};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ConnectError;
use crate::cause::{Cause, Condition, PodStatus, Reason};
use crate::certmanager::{EXPIRES, RENEWS};
use crate::health::{Health, Status};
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

/// Something that needs attention: what is wrong, on which object, why, and what to do next. The pods of a workload are
/// one with it.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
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
    /// How much of the workload it affects, such as `2 of 3 pods, 7 restarts`; empty for other objects.
    pub scope: String,
    pub next: String,
    /// Why its pods are not healthy; None for other objects.
    pub reason: Option<Reason>,
    /// The pod that says the most of the cause, whose logs, events and use tell more; None without one.
    pub pod: Option<String>,
    /// A warning read from the use, not from the object's status.
    pub from_metrics: bool,
}

impl Concern {
    fn same_object(&self, other: &Self) -> bool {
        (&self.namespace, &self.kind, &self.name) == (&other.namespace, &other.kind, &other.name)
    }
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
    let read = keep(pods, "/api/v1/pods", &mut failed);
    let mut nodes = keep(nodes, "/api/v1/nodes", &mut failed);
    for concern in &mut nodes.concerns {
        concern.cause = nodes
            .items
            .iter()
            .find(|(node, _)| node.metadata.name == concern.name)
            .and_then(|(node, _)| node.condition("Ready"))
            .map(|ready| ready.message.clone())
            .unwrap_or_default();
    }
    let mut healthy = read.healthy + nodes.healthy;
    let mut concerns = nodes.concerns;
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
    let mut concerns = by_workload(&read.items, concerns);
    let running: Vec<PodItem> = read
        .items
        .into_iter()
        .map(|(pod, _)| pod)
        .filter(PodItem::holds_capacity)
        .collect();
    let nodes: Vec<NodeItem> = nodes.items.into_iter().map(|(node, _)| node).collect();
    let mut overview = summarize(
        &nodes,
        &running,
        node_metrics.as_ref(),
        pod_metrics.as_ref(),
    );
    // A workload that runs out of memory is close to its limit too.
    overview.concerns.retain(|warning| {
        !concerns
            .iter()
            .any(|found| found.reason == Some(Reason::Memory) && found.same_object(warning))
    });
    concerns.append(&mut overview.concerns);
    // Stable, so each kind keeps the order of its list within a status.
    concerns.sort_by_key(|concern| std::cmp::Reverse(concern.status));
    overview.concerns = concerns;
    overview.healthy = healthy;
    overview.failures = failures;
    Ok(overview)
}

/// What the list of a kind gives: its unhealthy objects but the pods, which `by_workload` groups, how many are healthy,
/// and what `T` reads of each object.
struct Checked<T> {
    concerns: Vec<Concern>,
    healthy: u64,
    items: Vec<(T, Health)>,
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
        let rows = page.rows().zip(page.health(kind));
        let sent = sent["rows"].as_array_mut().into_iter().flatten();
        for (((namespace, name, cells), health), row) in rows.zip(sent) {
            match serde_json::from_value(row["object"].take()) {
                Ok(item) => checked.items.push((item, health)),
                Err(error) => unread = Some(error),
            }
            if !health.problem {
                checked.healthy += 1;
            } else if kind != "Pod" {
                checked.concerns.push(Concern {
                    status: health.status,
                    group: group.into(),
                    kind: kind.into(),
                    namespace: namespace.into(),
                    name: name.into(),
                    ..describe(kind, name, page.columns(), cells)
                });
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

/// The concerns with the unhealthy pods merged into the one of their workload, or as one of their own when the workload
/// itself is healthy or not listed.
fn by_workload(pods: &[(PodItem, Health)], concerns: Vec<Concern>) -> Vec<Concern> {
    #[derive(Default)]
    struct Pods<'a> {
        /// The pods that did not end and are not on their way out.
        all: usize,
        restarts: u64,
        problem: Option<Status>,
        unhealthy: Vec<(&'a PodItem, Cause)>,
    }
    let mut workloads: BTreeMap<(String, String, String), Pods> = BTreeMap::new();
    for (pod, health) in pods {
        if health.completed || health.status == Status::Terminating {
            continue;
        }
        let (_, kind, name) = owner(&pod.metadata);
        let found = workloads
            .entry((pod.metadata.namespace.clone(), kind, name))
            .or_default();
        found.all += 1;
        if health.status == Status::Ok {
            continue;
        }
        if health.problem {
            found.problem = found.problem.max(Some(health.status));
        }
        found.restarts += pod.status.restarts();
        found.unhealthy.push((pod, pod.cause()));
    }
    let explain = |concern: Concern, pods: Pods| -> Concern {
        // The first of the most telling ones, in the order of the list.
        let Some((pod, cause)) = pods.unhealthy.iter().min_by_key(|(_, cause)| cause.reason) else {
            return concern;
        };
        let mut why = vec![cause.why.clone()];
        if let Some((_, other)) = pods
            .unhealthy
            .iter()
            .find(|(_, other)| other.what != cause.what)
        {
            why.push(format!("Another pod {}.", other.what));
        }
        // A pod without a workload is the only one.
        let count = (concern.kind != "Pod").then(|| {
            let what = if pods.all == 1 { "pod" } else { "pods" };
            format!("{} of {} {what}", pods.unhealthy.len(), pods.all)
        });
        let restarts = match pods.restarts {
            0 => None,
            1 => Some("1 restart".into()),
            restarts => Some(format!("{restarts} restarts")),
        };
        Concern {
            status: concern.status.max(pods.problem.unwrap_or_default()),
            // A Job says that it failed, and its pods why.
            title: if concern.kind == "Job" && !concern.title.is_empty() {
                concern.title
            } else {
                format!("{} {}", concern.name, cause.what)
            },
            cause: why.join(" ").trim().into(),
            scope: [count, restarts]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(", "),
            next: advice(cause.reason).into(),
            reason: Some(cause.reason),
            pod: Some(pod.metadata.name.clone()),
            ..concern
        }
    };
    let mut grouped = Vec::new();
    for concern in concerns {
        let key = (
            concern.namespace.clone(),
            concern.kind.clone(),
            concern.name.clone(),
        );
        let pods = workloads.remove(&key);
        grouped.push(explain(concern, pods.unwrap_or_default()));
    }
    let mut alone: Vec<_> = Vec::new();
    for (pod, _) in pods {
        let (group, kind, name) = owner(&pod.metadata);
        let key = (pod.metadata.namespace.clone(), kind, name);
        if let Some(found) = workloads.remove(&key)
            && found.problem.is_some()
        {
            let concern = Concern {
                group,
                kind: key.1,
                namespace: key.0,
                name: key.2,
                ..Concern::default()
            };
            alone.push(explain(concern, found));
        }
    }
    alone.append(&mut grouped);
    alone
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
    // The use, the limit and the name of each pod close to its limit, by container of a workload.
    let mut near: BTreeMap<_, Vec<(f64, f64, &str)>> = BTreeMap::new();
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
                let (group, kind, name) = owner(meta);
                near.entry((&meta.namespace, group, kind, name, &container.name))
                    .or_default()
                    .push((use_.memory, limit, &meta.name));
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

    for ((namespace, group, kind, name, container), pods) in near {
        let share = |&(used, limit, _): &(f64, f64, &str)| used / limit;
        let Some(&(used, limit, pod)) = pods.iter().max_by(|a, b| share(a).total_cmp(&share(b)))
        else {
            continue;
        };
        concerns.push(Concern {
            status: Status::Pending,
            title: format!("{name} is close to its memory limit"),
            group,
            kind,
            namespace: namespace.clone(),
            name,
            cause: format!(
                "Container {container} uses {} of its {} limit ({}%).",
                bytes(used),
                bytes(limit),
                percent(used, limit)
            ),
            scope: match pods.len() {
                1 => String::new(),
                count => format!("{count} pods"),
            },
            next:
                "Raise its memory limit, or find what keeps growing: at the limit it is OOM killed."
                    .into(),
            reason: None,
            pod: Some(pod.into()),
            from_metrics: true,
        });
    }

    let mut node_list = Vec::new();
    for node in nodes {
        let name = node.metadata.name.as_str();
        let allocatable = &node.status.allocatable;
        let used = node_use.get(name);
        let asked = requested.get(name).copied().unwrap_or_default();
        let condition = |kind: &str| node.condition(kind);
        for (kind, what) in [
            ("MemoryPressure", "memory"),
            ("DiskPressure", "disk"),
            ("PIDPressure", "PID"),
        ] {
            if let Some(pressure) = condition(kind).filter(|c| c.status == "True") {
                concerns.push(node_concern(
                    name,
                    Status::Failing,
                    format!("Node {name} is under {what} pressure"),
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
                format!("Node {name} is close to memory pressure"),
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
        kind: "Node".into(),
        name: name.into(),
        cause,
        next: next.into(),
        from_metrics,
        ..Concern::default()
    }
}

/// The title, cause and next step of an unhealthy object from its row. A workload gets better ones from its pods.
fn describe(kind: &str, name: &str, columns: &[Column], cells: &[Value]) -> Concern {
    let text = |name: &str| cell(columns, cells, name).unwrap_or_default();
    let status = text("Status");
    let (title, cause, next) = match kind {
        "Deployment" | "StatefulSet" => {
            let ready = text("Ready");
            let none = ready.starts_with("0/");
            (
                format!(
                    "{name} {}",
                    if none {
                        "has no ready pod"
                    } else {
                        "is short of pods"
                    }
                ),
                format!("Ready: {ready}."),
                "Open it and read its conditions and events.",
            )
        }
        "DaemonSet" => (
            format!("{name} is short of pods"),
            format!("Ready: {}/{}.", text("Ready"), text("Desired")),
            "Open it and read its events.",
        ),
        "Job" => (
            format!("{name} failed"),
            format!("Completions: {}.", text("Completions")),
            "Open it and read its conditions and events.",
        ),
        "Node" => (
            format!("Node {name} is not ready"),
            String::new(),
            "Check the kubelet and the network of the node.",
        ),
        "PersistentVolumeClaim" if status == "Lost" => (
            format!("Volume claim {name} lost its volume"),
            format!("Volume {} is gone.", text("Volume")),
            "Restore the volume, or its data into a new claim.",
        ),
        "PersistentVolumeClaim" => (
            format!("Volume claim {name} waits for a volume"),
            format!(
                "Storage class {}, for {}.",
                text("StorageClass"),
                text("Age")
            ),
            "Read its events to see what its provisioner says.",
        ),
        "Certificate" => {
            let (expires, renews) = (text(EXPIRES), text(RENEWS));
            let now = Timestamp::now();
            let past = |time: &str| time.parse::<Timestamp>().is_ok_and(|time| time <= now);
            let (what, cause) = if past(&expires) {
                ("has expired", format!("Expired on {}.", day(&expires)))
            } else if past(&renews) {
                (
                    "is late to renew",
                    format!("Due on {}, expires on {}.", day(&renews), day(&expires)),
                )
            } else {
                ("is not ready", String::new())
            };
            (
                format!("Certificate {name} {what}"),
                cause,
                "Read the status of its CertificateRequest and challenges.",
            )
        }
        "Application" => (
            format!(
                "Argo CD app {name} is {}",
                text("Health Status").to_lowercase()
            ),
            format!("Sync status: {}.", text("Sync Status")),
            "Read which resources Argo CD reports as degraded or missing.",
        ),
        _ => (
            format!("{kind} {name} is not healthy"),
            status,
            "Open it and read its conditions and events.",
        ),
    };
    Concern {
        title,
        cause,
        next: next.into(),
        ..Concern::default()
    }
}

/// The date of an RFC 3339 time.
fn day(time: &str) -> &str {
    time.split('T').next().unwrap_or(time)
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

/// What to do about unhealthy pods, when their logs and events do not say it.
fn advice(reason: Reason) -> &'static str {
    match reason {
        Reason::Memory => "Raise its memory limit, or find what uses the memory.",
        Reason::Image => "Check the image name and tag, and the pull secret of the pod.",
        Reason::Unscheduled => "Lower what it requests, or make room on a node it may run on.",
        Reason::Lost => "Check the kubelet and the network of its node.",
        _ => "",
    }
}

/// The workload a pod belongs to, as its API group, kind and name: the Deployment of a ReplicaSet with a pod template
/// hash. A pod without a controller, or a static pod, whose controller is its Node, stands for itself.
fn owner(meta: &Meta) -> (String, String, String) {
    let Some(owner) = meta
        .owner_references
        .iter()
        .find(|owner| owner.controller && owner.kind != "Node")
    else {
        return (String::new(), "Pod".into(), meta.name.clone());
    };
    let group = owner
        .api_version
        .rsplit_once('/')
        .map_or("", |(group, _)| group);
    let hash = meta
        .labels
        .get("pod-template-hash")
        .map(|hash| format!("-{hash}"));
    let deployment = hash
        .filter(|_| owner.kind == "ReplicaSet" && group == "apps")
        .and_then(|hash| owner.name.strip_suffix(&hash));
    match deployment {
        Some(deployment) => (group.into(), "Deployment".into(), deployment.into()),
        None => (group.into(), owner.kind.clone(), owner.name.clone()),
    }
}

/// The workload a pod belongs to, such as `deploy/web`.
fn workload(meta: &Meta) -> String {
    let (_, kind, name) = owner(meta);
    let short = match kind.as_str() {
        "Deployment" => "deploy",
        "ReplicaSet" => "rs",
        "StatefulSet" => "sts",
        "DaemonSet" => "ds",
        kind => &kind.to_lowercase(),
    };
    format!("{short}/{name}")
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
    #[serde(rename = "apiVersion")]
    api_version: String,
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

    fn cause(&self) -> Cause {
        self.status.cause(|name| {
            let container = self
                .spec
                .containers
                .iter()
                .find(|container| container.name == name)?;
            container.resources.limits.memory.clone()
        })
    }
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

impl NodeItem {
    fn condition(&self, kind: &str) -> Option<&Condition> {
        self.status
            .conditions
            .iter()
            .find(|condition| condition.kind == kind)
    }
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
                json!([{ "apiVersion": "apps/v1", "kind": "ReplicaSet", "name": "web-7d9f", "controller": true }]),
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
                ("web is close to its memory limit", "web"),
                ("Node n1 is close to memory pressure", "n1")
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
            ("Node n1 is under memory pressure", Status::Failing, false)
        );
    }

    #[test]
    fn names_the_workload_of_a_pod() {
        let meta = |owner: Value, hash: &str| -> Meta {
            serde_json::from_value(json!({ "name": "p", "labels": { "pod-template-hash": hash }, "ownerReferences": owner })).unwrap()
        };
        let owner = |kind: &str, name: &str| json!([{ "apiVersion": "apps/v1", "kind": kind, "name": name, "controller": true }]);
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

    /// A pod of the ReplicaSet of `workload`, as the list gives it with its health.
    fn unhealthy(
        workload: &str,
        name: &str,
        status: Status,
        waiting: &str,
        last: &str,
    ) -> (PodItem, Health) {
        let pod = serde_json::from_value(json!({
            "metadata": { "namespace": "shop", "name": name, "labels": { "pod-template-hash": "7d9f" }, "ownerReferences": [
                { "apiVersion": "apps/v1", "kind": "ReplicaSet", "name": format!("{workload}-7d9f"), "controller": true },
            ] },
            "spec": { "containers": [{ "name": "c", "resources": { "limits": { "memory": "256Mi" } } }] },
            "status": { "containerStatuses": [{
                "name": "c", "ready": status == Status::Ok, "restartCount": 3, "image": "registry.lan/c:1",
                "state": { "waiting": { "reason": waiting, "message": "not found" } },
                "lastState": { "terminated": { "reason": last, "exitCode": 137 } },
            }] },
        }))
        .unwrap();
        let problem = matches!(status, Status::Failing);
        (
            pod,
            Health {
                status,
                problem,
                ..Health::default()
            },
        )
    }

    fn down(kind: &str, name: &str, columns: &[&str], cells: Value) -> Concern {
        let columns: Vec<Column> = serde_json::from_value(json!(
            columns
                .iter()
                .map(|name| json!({ "name": name, "type": "string" }))
                .collect::<Vec<_>>()
        ))
        .unwrap();
        Concern {
            status: Status::Failing,
            kind: kind.into(),
            namespace: "shop".into(),
            name: name.into(),
            ..describe(kind, name, &columns, cells.as_array().unwrap())
        }
    }

    #[test]
    fn two_pods_of_one_deployment_are_one_entry_with_the_cause() {
        use Status::{Failing, Ok, Pending};
        let pods = [
            unhealthy("web", "web-1", Ok, "", ""),
            unhealthy("web", "web-2", Failing, "ImagePullBackOff", ""),
            unhealthy(
                "worker",
                "worker-1",
                Failing,
                "CrashLoopBackOff",
                "OOMKilled",
            ),
            unhealthy(
                "worker",
                "worker-2",
                Failing,
                "CrashLoopBackOff",
                "OOMKilled",
            ),
            // Not a problem yet, on its own.
            unhealthy("fresh", "fresh-1", Pending, "ContainerCreating", ""),
        ];
        let deployment = down("Deployment", "worker", &["Ready"], json!(["0/2"]));
        assert_eq!(deployment.title, "worker has no ready pod");
        let concerns = by_workload(&pods, vec![deployment]);
        assert_eq!(concerns.len(), 2, "{concerns:?}");
        let [web, worker] = &concerns[..] else {
            panic!()
        };
        assert_eq!(
            (web.title.as_str(), web.cause.as_str(), web.scope.as_str()),
            (
                "web cannot find its image",
                "The registry has no image registry.lan/c:1.",
                "1 of 2 pods, 3 restarts"
            )
        );
        assert_eq!(
            (web.group.as_str(), web.kind.as_str(), web.status),
            ("apps", "Deployment", Failing)
        );
        assert_eq!(
            (
                worker.title.as_str(),
                worker.cause.as_str(),
                worker.scope.as_str()
            ),
            (
                "worker is out of memory",
                "Container c reached its 256Mi memory limit (OOMKilled).",
                "2 of 2 pods, 6 restarts"
            )
        );
        assert_eq!(
            (worker.pod.as_deref(), worker.reason),
            (Some("worker-1"), Some(Reason::Memory))
        );
    }

    #[test]
    fn a_workload_whose_pods_disagree_says_so_and_one_without_pods_says_what_it_can() {
        let pods = [
            unhealthy("web", "web-1", Status::Failing, "ImagePullBackOff", ""),
            unhealthy(
                "web",
                "web-2",
                Status::Failing,
                "CrashLoopBackOff",
                "OOMKilled",
            ),
        ];
        let empty = down("Deployment", "empty", &["Ready"], json!(["1/3"]));
        let concerns = by_workload(&pods, vec![empty]);
        assert!(
            concerns[0]
                .cause
                .ends_with("Another pod cannot find its image."),
            "{concerns:?}"
        );
        assert_eq!(
            (concerns[1].title.as_str(), concerns[1].cause.as_str()),
            ("empty is short of pods", "Ready: 1/3.")
        );
    }

    #[test]
    fn describes_the_other_kinds_from_their_row() {
        let title =
            |kind: &str, columns: &[&str], cells: Value| down(kind, "x", columns, cells).title;
        assert_eq!(
            title("PersistentVolumeClaim", &["Status"], json!(["Pending"])),
            "Volume claim x waits for a volume"
        );
        assert_eq!(
            title("Application", &["Health Status"], json!(["Degraded"])),
            "Argo CD app x is degraded"
        );
        assert_eq!(
            title("Certificate", &[EXPIRES], json!(["2026-01-01T00:00:00Z"])),
            "Certificate x has expired"
        );
        assert_eq!(
            title("Certificate", &["Ready"], json!(["False"])),
            "Certificate x is not ready"
        );
    }
}
