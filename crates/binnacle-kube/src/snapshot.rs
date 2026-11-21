//! What Home shows of a cluster: counts and versions only, never object data or secrets.
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use kube::Client;
use serde_json::Value;

use crate::ConnectError;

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
    pub unhealthy_pods: u64,
    /// Whether the cluster serves the metrics API (metrics-server or another adapter).
    pub metrics_api: bool,
    pub argo_cd: bool,
    /// Milliseconds since the Unix epoch.
    pub last_connected: u64,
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

pub async fn snapshot(client: &Client) -> Result<Snapshot, ConnectError> {
    let probe = probe(client).await?;
    // shortcut: unhealthy is a pod phase other than Running or Succeeded, so a crash-looping Running pod counts as
    // healthy; use the unhealthy evaluation of #18 when it lands.
    let unhealthy: Value = client
        .request(get(
            "/api/v1/pods?fieldSelector=status.phase!=Running,status.phase!=Succeeded",
        )?)
        .await?;
    Ok(Snapshot {
        probe,
        namespaces: count(client, "/api/v1/namespaces").await?,
        pods: count(client, "/api/v1/pods").await?,
        unhealthy_pods: unhealthy["items"].as_array().map_or(0, Vec::len) as u64,
        metrics_api: served(client, "/apis/metrics.k8s.io").await?,
        argo_cd: served(client, "/apis/argoproj.io").await?,
        last_connected: duration_ms(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default(),
        ),
    })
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
    fn a_node_is_ready_only_with_a_true_ready_condition() {
        let node = |status: &str| json!({ "status": { "conditions": [{ "type": "Ready", "status": status }] } });
        assert!(ready(&node("True")));
        assert!(!ready(&node("Unknown")));
        assert!(!ready(&json!({ "status": {} })));
    }
}
