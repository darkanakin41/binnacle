//! What Home shows of a cluster: counts and versions only, never object data or secrets.
use std::collections::BTreeMap;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use kube::Client;
use serde_json::Value;

use crate::ConnectError;
use crate::health::Status;
use crate::store::Table;
use crate::watch::table_request;

/// The kinds Home and the sidebar badges check, by sidebar id (`<API group>/<Kind>`), with their list path.
pub(crate) const CHECKED: [(&str, &str); 7] = [
    ("/Pod", "/api/v1/pods"),
    ("/Node", "/api/v1/nodes"),
    ("/PersistentVolumeClaim", "/api/v1/persistentvolumeclaims"),
    ("batch/Job", "/apis/batch/v1/jobs"),
    (
        "autoscaling/HorizontalPodAutoscaler",
        "/apis/autoscaling/v2/horizontalpodautoscalers",
    ),
    (
        "cert-manager.io/Certificate",
        "/apis/cert-manager.io/v1/certificates",
    ),
    (
        "argoproj.io/Application",
        "/apis/argoproj.io/v1alpha1/applications",
    ),
];
const PAGE_SIZE: u32 = 500;

/// The cheap live part of a snapshot: the version and node readiness.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    pub version: String,
    pub distribution: String,
    pub nodes_ready: u64,
    pub nodes: u64,
    pub latency_ms: u64,
}

/// What Home remembers of a cluster from the last time the user opened it.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    #[serde(flatten)]
    pub probe: Probe,
    pub namespaces: u64,
    pub pods: u64,
    /// The unhealthy objects of the checked kinds; snapshots saved before it counted pods only.
    #[serde(default, alias = "unhealthyPods")]
    pub unhealthy: u64,
    /// The badge of each checked kind that has one, by sidebar id.
    #[serde(default)]
    pub problems: BTreeMap<String, Problems>,
    /// When the problems were counted, in milliseconds since the Unix epoch; 0 in snapshots saved before the app
    /// counted them again while connected, whose problems are as of `last_connected`.
    #[serde(default)]
    pub problems_at: u64,
    /// Whether the cluster serves the metrics API (metrics-server or another adapter).
    pub metrics_api: bool,
    pub argo_cd: bool,
    /// Milliseconds since the Unix epoch.
    pub last_connected: u64,
}

/// A sidebar badge: the unhealthy objects of a kind in the colour of the worst, or, when none is, the objects at
/// their limit, which are shown but never counted as unhealthy.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Problems {
    pub status: Status,
    pub count: u64,
}

impl Problems {
    pub fn unhealthy(&self) -> u64 {
        if self.status == Status::Limit {
            0
        } else {
            self.count
        }
    }
}

/// Asks for the version and the nodes, nothing else.
pub async fn probe(client: &Client) -> Result<Probe, ConnectError> {
    let start = Instant::now();
    let version = client.apiserver_version().await?.git_version;
    let latency_ms = duration_ms(start.elapsed());
    let nodes: Value = client.request(get("/api/v1/nodes")?).await?;
    let nodes = nodes["items"].as_array().cloned().unwrap_or_default();
    Ok(Probe {
        distribution: distribution(&version).into(),
        version,
        nodes_ready: nodes.iter().filter(|node| ready(node)).count() as u64,
        nodes: nodes.len() as u64,
        latency_ms,
    })
}

impl Snapshot {
    /// Keeps problems counted again at `at`, and the unhealthy total Home shows with them.
    pub fn set_problems(&mut self, problems: BTreeMap<String, Problems>, at: u64) {
        self.unhealthy = problems.values().map(Problems::unhealthy).sum();
        self.problems = problems;
        self.problems_at = at;
    }

    /// When the problems were counted.
    pub fn problems_at(&self) -> u64 {
        self.problems_at.max(self.last_connected)
    }
}

pub async fn snapshot(client: &Client) -> Result<Snapshot, ConnectError> {
    let probe = probe(client).await?;
    let problems = problems(client).await?;
    let now = now_ms();
    let mut snapshot = Snapshot {
        probe,
        namespaces: count(client, "/api/v1/namespaces").await?,
        pods: count(client, "/api/v1/pods").await?,
        unhealthy: 0,
        problems: BTreeMap::new(),
        problems_at: 0,
        metrics_api: served(client, "/apis/metrics.k8s.io").await?,
        argo_cd: served(client, "/apis/argoproj.io").await?,
        last_connected: now,
    };
    snapshot.set_problems(problems, now);
    Ok(snapshot)
}

/// The badge of each checked kind that has one, by sidebar id, in every namespace.
pub async fn problems(client: &Client) -> Result<BTreeMap<String, Problems>, ConnectError> {
    let mut problems = BTreeMap::new();
    for (id, path) in CHECKED {
        let kind = id.rsplit('/').next().unwrap_or(id);
        if let Some(found) = problems_of(client, kind, path).await? {
            problems.insert(id.to_string(), found);
        }
    }
    Ok(problems)
}

/// Milliseconds since the Unix epoch.
pub fn now_ms() -> u64 {
    duration_ms(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default(),
    )
}

fn get(path: &str) -> Result<http::Request<Vec<u8>>, ConnectError> {
    Ok(http::Request::get(path).body(Vec::new())?)
}

fn duration_ms(duration: Duration) -> u64 {
    duration.as_millis().try_into().unwrap_or(u64::MAX)
}

/// Counts the objects of a list from one item and the server's count of the rest, without downloading them.
async fn count(client: &Client, path: &str) -> Result<u64, ConnectError> {
    let page: Value = client.request(get(&format!("{path}?limit=1"))?).await?;
    let items = page["items"].as_array().map_or(0, Vec::len) as u64;
    Ok(items + page["metadata"]["remainingItemCount"].as_u64().unwrap_or(0))
}

/// The badge of a kind from its rows in every namespace, or None when all are healthy, the cluster does not serve the
/// kind or the user may not list it. The rows come without their object (`includeObject=None`), about 200 B each,
/// but Certificates.
async fn problems_of(
    client: &Client,
    kind: &str,
    path: &str,
) -> Result<Option<Problems>, ConnectError> {
    let (mut unhealthy, mut limits) = (Vec::new(), 0);
    pages(client, kind, path, "None", |page| {
        for health in page.health(kind) {
            if health.problem {
                unhealthy.push(health.status);
            } else if health.status == Status::Limit {
                limits += 1;
            }
        }
    })
    .await?;
    Ok(badge(&unhealthy, limits))
}

/// Gives each page of the `kind` Table at `path` in every namespace to `each`, with its object as `include` says;
/// nothing when the cluster does not serve the kind or the user may not list it.
pub(crate) async fn pages(
    client: &Client,
    kind: &str,
    path: &str,
    include: &str,
    mut each: impl FnMut(&Table),
) -> Result<(), ConnectError> {
    let mut next = String::new();
    loop {
        // A Certificate's expiry is in its status, and an IngressRoute's hosts in its spec, which only the object holds.
        let certificates = kind == "Certificate";
        let routes = kind == "IngressRoute";
        let include = if certificates || routes {
            "Object"
        } else {
            include
        };
        let uri = format!("{path}?limit={PAGE_SIZE}&includeObject={include}&continue={next}");
        let mut page: Value = match client.request(table_request(&uri)).await {
            Err(kube::Error::Api(status)) if status.is_not_found() || status.is_forbidden() => {
                return Ok(());
            }
            page => page?,
        };
        if certificates {
            crate::certmanager::add_validity(&mut page);
        }
        if routes {
            crate::traefik::add_routing(&mut page);
        }
        let page: Table = serde_json::from_value(page)?;
        each(&page);
        next = page.metadata.next;
        if next.is_empty() {
            return Ok(());
        }
    }
}

fn badge(unhealthy: &[Status], limits: u64) -> Option<Problems> {
    match unhealthy.iter().max() {
        Some(&status) => Some(Problems {
            status,
            count: unhealthy.len() as u64,
        }),
        None => (limits > 0).then_some(Problems {
            status: Status::Limit,
            count: limits,
        }),
    }
}

async fn served(client: &Client, path: &str) -> Result<bool, ConnectError> {
    match client.request_text(get(path)?).await {
        Ok(_) => Ok(true),
        Err(kube::Error::Api(status)) if status.is_not_found() => Ok(false),
        Err(error) => Err(error.into()),
    }
}

fn ready(node: &Value) -> bool {
    node["status"]["conditions"]
        .as_array()
        .is_some_and(|conditions| {
            conditions
                .iter()
                .any(|condition| condition["type"] == "Ready" && condition["status"] == "True")
        })
}

/// The distribution as the version string marks it, such as `v1.31.4+k3s1` or `v1.30.5-eks-ce1d5eb`.
fn distribution(version: &str) -> &'static str {
    [
        ("k3s", "k3s"),
        ("rke2", "RKE2"),
        ("-eks-", "EKS"),
        ("-gke.", "GKE"),
    ]
    .into_iter()
    .find(|(mark, _)| version.contains(mark))
    .map_or("Kubernetes", |(_, name)| name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_the_distribution_from_the_version() {
        assert_eq!(distribution("v1.35.5+k3s1"), "k3s");
        assert_eq!(distribution("v1.31.4+rke2r1"), "RKE2");
        assert_eq!(distribution("v1.30.5-eks-ce1d5eb"), "EKS");
        assert_eq!(distribution("v1.30.5-gke.1014001"), "GKE");
        assert_eq!(distribution("v1.33.1"), "Kubernetes");
    }

    #[test]
    fn a_badge_counts_the_unhealthy_in_the_worst_colour_or_else_the_objects_at_limit() {
        use Status::*;
        assert_eq!(
            badge(&[Pending, Failing, Unknown], 2),
            Some(Problems {
                status: Failing,
                count: 3
            })
        );
        assert_eq!(
            badge(&[], 2),
            Some(Problems {
                status: Limit,
                count: 2
            })
        );
        assert_eq!(badge(&[], 0), None);
        assert_eq!(
            Problems {
                status: Limit,
                count: 2
            }
            .unhealthy(),
            0
        );
    }

    #[test]
    fn evaluates_rows_listed_without_their_object() {
        let page: Table = serde_json::from_value(json!({
            "columnDefinitions": [
                { "name": "Name", "type": "string" },
                { "name": "Status", "type": "string" },
            ],
            "rows": [
                { "cells": ["a", "CrashLoopBackOff"], "object": null },
                { "cells": ["b", "Running"] },
            ],
        }))
        .unwrap();
        let problems: Vec<bool> = page.health("Pod").map(|health| health.problem).collect();
        assert_eq!(problems, [true, false]);
    }

    #[test]
    fn reads_snapshots_saved_before_every_kind_was_checked() {
        let saved = json!({
            "version": "v1.33.1", "distribution": "k3s", "nodesReady": 1, "nodes": 1, "latencyMs": 3,
            "namespaces": 4, "pods": 9, "unhealthyPods": 2, "metricsApi": false, "argoCd": false, "lastConnected": 1,
        });
        let snapshot: Snapshot = serde_json::from_value(saved).unwrap();
        assert_eq!((snapshot.unhealthy, snapshot.problems.len()), (2, 0));
        assert_eq!(snapshot.problems_at(), 1, "problems as of the connection");
    }

    #[test]
    fn problems_counted_again_replace_the_badges_and_the_unhealthy_total() {
        let saved = json!({
            "version": "v1.33.1", "distribution": "k3s", "nodesReady": 1, "nodes": 1, "latencyMs": 3, "namespaces": 4,
            "pods": 9, "unhealthy": 2, "problems": { "/Pod": { "status": "fail", "count": 2 } },
            "metricsApi": false, "argoCd": false, "lastConnected": 1,
        });
        let mut snapshot: Snapshot = serde_json::from_value(saved).unwrap();
        let limit = Problems {
            status: Status::Limit,
            count: 3,
        };
        snapshot.set_problems(
            BTreeMap::from([("/PersistentVolumeClaim".into(), limit)]),
            5,
        );
        assert_eq!(
            snapshot.unhealthy, 0,
            "objects at their limit are not unhealthy"
        );
        assert_eq!(
            snapshot.problems.get("/Pod"),
            None,
            "a pod that recovered leaves its badge"
        );
        assert_eq!(snapshot.problems_at(), 5);
    }

    #[test]
    fn a_node_is_ready_only_with_a_true_ready_condition() {
        let node = |status: &str| json!({ "status": { "conditions": [{ "type": "Ready", "status": status }] } });
        assert!(ready(&node("True")));
        assert!(!ready(&node("Unknown")));
        assert!(!ready(&json!({ "status": {} })));
    }
}
