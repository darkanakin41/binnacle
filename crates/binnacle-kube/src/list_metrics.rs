//! The CPU and memory columns of the pod and node lists: the use of the pods or nodes from one metrics API list per
//! namespace at most, never one request per row, and the limits each row compares its use to.
use std::collections::HashMap;
use std::time::Duration;

use kube::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::store::nullable;

/// The metrics-server default resolution: asking more often reads the same sample again.
pub const INTERVAL: Duration = Duration::from_secs(15);

/// CPU in cores, memory in bytes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Amount {
    pub cpu: f64,
    pub memory: f64,
}

/// What a row's use compares to: a node's allocatable, or a pod's limits when every container sets one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Limits {
    pub cpu: Option<f64>,
    pub memory: Option<f64>,
}

/// The use of each pod as `namespace/name`, or of each node as `/name`.
pub type Usage = HashMap<String, Amount>;

/// Kubernetes quantities as the API gives them, such as `250m` and `128Mi`.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct Quantities {
    cpu: Option<String>,
    memory: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct MetricsList {
    #[serde(deserialize_with = "nullable")]
    items: Vec<Item>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Item {
    metadata: Meta,
    /// A node's use.
    usage: Option<Quantities>,
    /// A pod's use is the sum of its containers'.
    #[serde(deserialize_with = "nullable")]
    containers: Vec<ContainerUsage>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Meta {
    namespace: String,
    name: String,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct ContainerUsage {
    usage: Quantities,
}

/// The use of every node, or of the pods of `namespace`, or of every pod without one, in one list request.
pub async fn list(
    client: &Client,
    nodes: bool,
    namespace: Option<&str>,
) -> Result<Usage, kube::Error> {
    let path = match (nodes, namespace) {
        (true, _) => "/apis/metrics.k8s.io/v1beta1/nodes".to_string(),
        (false, Some(namespace)) => {
            format!("/apis/metrics.k8s.io/v1beta1/namespaces/{namespace}/pods")
        }
        (false, None) => "/apis/metrics.k8s.io/v1beta1/pods".to_string(),
    };
    let request = http::Request::get(path)
        .body(Vec::new())
        .map_err(kube::Error::HttpError)?;
    read(&client.request_text(request).await?).map_err(kube::Error::SerdeError)
}

/// The use in a `PodMetricsList` or a `NodeMetricsList`; a pod or node whose use it cannot read is left out.
pub fn read(list: &str) -> serde_json::Result<Usage> {
    Ok(usage(serde_json::from_str(list)?))
}

/// Which pods a pod list needs the use of.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Scope {
    /// The namespaces the list shows; empty for every namespace.
    pub namespaces: Vec<String>,
    /// The namespaces of its rows.
    pub visible: Vec<String>,
}

/// The use of the pods of `scope`, with one list per namespace it shows, or one list of every pod when it shows every
/// namespace. A user who may not list them across the cluster gets one list per visible namespace instead. A namespace
/// whose list fails has no use.
async fn pods<F, Fut>(list: F, scope: &Scope) -> Result<Usage, kube::Error>
where
    F: Fn(Option<String>) -> Fut,
    Fut: Future<Output = Result<Usage, kube::Error>>,
{
    let namespaces = if scope.namespaces.is_empty() {
        match list(None).await {
            Err(kube::Error::Api(status)) if status.is_forbidden() => &scope.visible,
            all => return all,
        }
    } else {
        &scope.namespaces
    };
    let lists = futures::future::join_all(
        namespaces
            .iter()
            .map(|namespace| list(Some(namespace.clone()))),
    )
    .await;
    Ok(lists
        .into_iter()
        .flat_map(Result::unwrap_or_default)
        .collect())
}

/// Reads the use every INTERVAL, the first time at once, of every node or of the pods of the `scope` it gets then, and
/// gives it to `apply` until either returns None or false. A failed read, such as on a cluster without the metrics API,
/// gives no use.
pub async fn follow(
    client: Client,
    nodes: bool,
    mut scope: impl FnMut() -> Option<Scope>,
    mut apply: impl FnMut(Usage) -> bool,
) {
    let mut tick = tokio::time::interval(INTERVAL);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        let usage = if nodes {
            list(&client, true, None).await
        } else {
            let Some(scope) = scope() else { return };
            pods(
                |namespace| {
                    let client = client.clone();
                    async move { list(&client, false, namespace.as_deref()).await }
                },
                &scope,
            )
            .await
        };
        if !apply(usage.unwrap_or_default()) {
            return;
        }
    }
}

fn usage(list: MetricsList) -> Usage {
    list.items
        .into_iter()
        .filter_map(|item| {
            let amount = match item.usage {
                Some(usage) => usage.amount()?,
                None => item
                    .containers
                    .iter()
                    .map(|container| container.usage.amount())
                    .sum::<Option<Amount>>()?,
            };
            let Meta { namespace, name } = item.metadata;
            Some((format!("{namespace}/{name}"), amount))
        })
        .collect()
}

impl std::iter::Sum for Amount {
    fn sum<I: Iterator<Item = Self>>(amounts: I) -> Self {
        amounts.fold(Amount::default(), |sum, next| Amount {
            cpu: sum.cpu + next.cpu,
            memory: sum.memory + next.memory,
        })
    }
}

impl Quantities {
    fn amount(&self) -> Option<Amount> {
        Some(Amount {
            cpu: quantity(self.cpu.as_deref()?)?,
            memory: quantity(self.memory.as_deref()?)?,
        })
    }
}

/// A node's allocatable, or for a pod, the sum of the limits of its `containers` when every one sets it; None for a row
/// that has neither, of another kind.
pub(crate) fn limits(
    allocatable: Option<&Quantities>,
    containers: &[&Quantities],
) -> Option<Limits> {
    if allocatable.is_none() && containers.is_empty() {
        return None;
    }
    let read = |pick: fn(&Quantities) -> &Option<String>| match allocatable {
        Some(allocatable) => pick(allocatable).as_deref().and_then(quantity),
        None => containers
            .iter()
            .map(|limits| pick(limits).as_deref().and_then(quantity))
            .sum(),
    };
    Some(Limits {
        cpu: read(|quantities| &quantities.cpu),
        memory: read(|quantities| &quantities.memory),
    })
}

/// The number a Kubernetes quantity stands for, such as 0.25 for `250m`; None for one it cannot read.
pub(crate) fn quantity(text: &str) -> Option<f64> {
    let number = text.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    let factor = match &text[number.len()..] {
        "" => 1.0,
        "n" => 1e-9,
        "u" => 1e-6,
        "m" => 1e-3,
        "k" => 1e3,
        "M" => 1e6,
        "G" => 1e9,
        "T" => 1e12,
        "P" => 1e15,
        "E" => 1e18,
        "Ki" => 1024.0,
        "Mi" => 1024f64.powi(2),
        "Gi" => 1024f64.powi(3),
        "Ti" => 1024f64.powi(4),
        "Pi" => 1024f64.powi(5),
        "Ei" => 1024f64.powi(6),
        _ => return None,
    };
    Some(number.parse::<f64>().ok()? * factor)
}

/// Keeps of each row's object what the lists read: the metadata, a pod's container limits and a node's allocatable.
/// The watch reads pods and nodes with their object for these, and drops the rest of it.
pub(crate) fn keep_limits(table: &mut Value) {
    for row in table["rows"].as_array_mut().into_iter().flatten() {
        let mut object = row["object"].take();
        let containers: Vec<Value> = object["spec"]["containers"]
            .as_array_mut()
            .into_iter()
            .flatten()
            .map(|container| json!({ "resources": { "limits": container["resources"]["limits"].take() } }))
            .collect();
        row["object"] = json!({
            "kind": object["kind"].take(),
            "apiVersion": object["apiVersion"].take(),
            "metadata": object["metadata"].take(),
            "spec": { "containers": containers },
            "status": { "allocatable": object["status"]["allocatable"].take() },
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// Lists as `pods` asks, as a user who may list the pod metrics of `allowed` only, and records the requests.
    async fn scoped(scope: Scope, allowed: &[&str]) -> (Usage, Vec<Option<String>>) {
        let asked = Mutex::new(Vec::new());
        let usage = pods(
            |namespace: Option<String>| {
                asked.lock().unwrap().push(namespace.clone());
                let allowed = namespace
                    .as_deref()
                    .is_some_and(|namespace| allowed.contains(&namespace));
                async move {
                    match namespace {
                        Some(namespace) if allowed => Ok(Usage::from([(
                            format!("{namespace}/web"),
                            Amount::default(),
                        )])),
                        _ => Err(kube::Error::Api(Box::new(kube::core::Status::failure(
                            "forbidden",
                            "Forbidden",
                        )))),
                    }
                }
            },
            &scope,
        )
        .await
        .unwrap();
        (usage, asked.into_inner().unwrap())
    }

    fn scope(namespaces: &[&str], visible: &[&str]) -> Scope {
        Scope {
            namespaces: namespaces.iter().map(|&n| n.into()).collect(),
            visible: visible.iter().map(|&n| n.into()).collect(),
        }
    }

    #[tokio::test]
    async fn lists_the_namespaces_a_list_shows_one_by_one() {
        let (usage, asked) = scoped(scope(&["apps"], &["apps", "db"]), &["apps", "db"]).await;
        assert_eq!(asked, [Some("apps".to_string())]);
        assert_eq!(usage.keys().collect::<Vec<_>>(), ["apps/web"]);
    }

    #[tokio::test]
    async fn falls_back_to_one_list_per_visible_namespace_when_the_cluster_list_is_forbidden() {
        let (usage, asked) = scoped(scope(&[], &["apps", "db"]), &["apps"]).await;
        assert_eq!(
            asked,
            [None, Some("apps".to_string()), Some("db".to_string())]
        );
        assert_eq!(usage.keys().collect::<Vec<_>>(), ["apps/web"]);
    }

    #[test]
    fn reads_quantities() {
        assert_eq!(quantity("250m"), Some(0.25));
        assert_eq!(quantity("1520318n"), Some(0.001520318));
        assert_eq!(quantity("2"), Some(2.0));
        assert_eq!(quantity("128Mi"), Some(128.0 * 1024.0 * 1024.0));
        assert_eq!(quantity("1e3"), Some(1000.0));
        assert_eq!(quantity("1E"), Some(1e18));
        assert_eq!(quantity("12Zi"), None);
        assert_eq!(quantity(""), None);
    }

    #[test]
    fn sums_the_containers_of_a_pod_and_reads_a_node() {
        let pods: MetricsList = serde_json::from_value(json!({ "items": [
            { "metadata": { "namespace": "apps", "name": "web" }, "containers": [
                { "name": "web", "usage": { "cpu": "100m", "memory": "64Mi" } },
                { "name": "sidecar", "usage": { "cpu": "50m", "memory": "16Mi" } },
            ] },
            { "metadata": { "namespace": "apps", "name": "broken" }, "containers": [{ "name": "a", "usage": { "cpu": "1x" } }] },
        ] }))
        .unwrap();
        let usage = usage(pods);
        assert_eq!(usage.len(), 1);
        let web = usage["apps/web"];
        assert!((web.cpu - 0.15).abs() < 1e-9);
        assert_eq!(web.memory, 80.0 * 1024.0 * 1024.0);

        let nodes: MetricsList = serde_json::from_value(json!({ "items": [
            { "metadata": { "name": "node-1" }, "usage": { "cpu": "2", "memory": "1Gi" } },
        ] }))
        .unwrap();
        assert_eq!(
            super::usage(nodes)["/node-1"],
            Amount {
                cpu: 2.0,
                memory: 1024f64.powi(3)
            }
        );
    }

    #[test]
    fn a_pod_has_a_limit_only_when_every_container_sets_one() {
        let set = |cpu: Option<&str>, memory: Option<&str>| Quantities {
            cpu: cpu.map(Into::into),
            memory: memory.map(Into::into),
        };
        let (a, b) = (set(Some("500m"), Some("1Gi")), set(Some("1"), None));
        assert_eq!(
            limits(None, &[&a, &b]),
            Some(Limits {
                cpu: Some(1.5),
                memory: None
            })
        );
        assert_eq!(limits(None, &[]), None);
        assert_eq!(
            limits(Some(&set(Some("4"), Some("8Gi"))), &[]),
            Some(Limits {
                cpu: Some(4.0),
                memory: Some(8.0 * 1024f64.powi(3))
            })
        );
    }

    #[test]
    fn keeps_the_metadata_and_the_limits_of_a_row_object() {
        let mut table = json!({ "rows": [{ "cells": ["web"], "object": {
            "kind": "Pod", "apiVersion": "v1",
            "metadata": { "name": "web", "namespace": "apps" },
            "spec": { "nodeName": "n", "containers": [{ "name": "web", "image": "x", "resources": { "limits": { "cpu": "1" } } }] },
            "status": { "phase": "Running" },
        } }] });
        keep_limits(&mut table);
        assert_eq!(
            table["rows"][0]["object"],
            json!({
                "kind": "Pod", "apiVersion": "v1",
                "metadata": { "name": "web", "namespace": "apps" },
                "spec": { "containers": [{ "resources": { "limits": { "cpu": "1" } } }] },
                "status": { "allocatable": null },
            })
        );
    }
}
