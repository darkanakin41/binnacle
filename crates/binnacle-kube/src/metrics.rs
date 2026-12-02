//! Current CPU and memory use of a node or a pod: from the metrics API (metrics-server or another adapter), or without
//! it from the kubelet stats summary through `nodes/proxy`. Values are Kubernetes quantities, as the metrics API
//! gives them.
use kube::Client;
use serde_json::Value;

use crate::ConnectError;

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    MetricsApi,
    Kubelet,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Usage {
    pub cpu: String,
    pub memory: String,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ContainerUsage {
    pub name: String,
    #[serde(flatten)]
    pub usage: Usage,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Metrics {
    pub source: Source,
    /// The node's use; None for a pod, whose use is the sum of its containers'.
    pub usage: Option<Usage>,
    pub containers: Vec<ContainerUsage>,
}

/// The use of the node `name`.
pub async fn node(client: &Client, name: &str) -> Result<Metrics, ConnectError> {
    let served = get(
        client,
        &format!("/apis/metrics.k8s.io/v1beta1/nodes/{name}"),
    )
    .await;
    fallback(served.map(|metrics| node_from_api(&metrics)), || {
        from_kubelet(client, name, None)
    })
    .await
}

/// The use of the pod `name` in `namespace`, which runs on `node` (empty while it is not scheduled).
pub async fn pod(
    client: &Client,
    namespace: &str,
    name: &str,
    node: &str,
) -> Result<Metrics, ConnectError> {
    let served = get(
        client,
        &format!("/apis/metrics.k8s.io/v1beta1/namespaces/{namespace}/pods/{name}"),
    )
    .await;
    fallback(served.map(|metrics| pod_from_api(&metrics)), || {
        from_kubelet(client, node, Some((namespace, name)))
    })
    .await
}

/// The use of the node, or of the `pod` (namespace, name) on it, from the stats summary of its kubelet.
pub async fn from_kubelet(
    client: &Client,
    node: &str,
    pod: Option<(&str, &str)>,
) -> Result<Metrics, ConnectError> {
    if node.is_empty() {
        return Err(ConnectError::Failed {
            message: "the pod runs on no node yet".into(),
        });
    }
    let summary = get(client, &format!("/api/v1/nodes/{node}/proxy/stats/summary")).await?;
    let missing = || ConnectError::Failed {
        message: format!("the kubelet of {node} has no stats for it yet"),
    };
    match pod {
        None => Ok(Metrics {
            source: Source::Kubelet,
            usage: Some(kubelet_usage(&summary["node"]).ok_or_else(missing)?),
            containers: Vec::new(),
        }),
        Some((namespace, name)) => {
            let stats = summary["pods"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|stats| {
                    stats["podRef"]["namespace"] == namespace && stats["podRef"]["name"] == name
                })
                .ok_or_else(missing)?;
            Ok(Metrics {
                source: Source::Kubelet,
                usage: None,
                containers: containers(&stats["containers"], kubelet_usage),
            })
        }
    }
}

/// The metrics API answer, or the kubelet's when the API server refused the metrics API request, such as on a cluster
/// without it.
async fn fallback<F: Future<Output = Result<Metrics, ConnectError>>>(
    served: Result<Metrics, kube::Error>,
    kubelet: impl FnOnce() -> F,
) -> Result<Metrics, ConnectError> {
    match served {
        Err(kube::Error::Api(api)) => kubelet().await.map_err(|error| ConnectError::Failed {
            message: format!(
                "No metrics: metrics.k8s.io answered \"{}\", and the kubelet stats summary, which needs get on \
                 nodes/proxy, answered \"{}\".",
                api.message,
                error_message(&error)
            ),
        }),
        served => Ok(served?),
    }
}

/// The hard eviction thresholds of the kubelet of `node`, such as `memory.available` to `100Mi`, from its configz
/// through `nodes/proxy`. Only the signals the kubelet config sets are there.
pub async fn eviction(
    client: &Client,
    node: &str,
) -> Result<std::collections::BTreeMap<String, String>, ConnectError> {
    let config = get(client, &format!("/api/v1/nodes/{node}/proxy/configz")).await?;
    Ok(config["kubeletconfig"]["evictionHard"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(signal, threshold)| Some((signal.clone(), threshold.as_str()?.to_owned())))
        .collect())
}

/// The space used on the filesystem of a PersistentVolumeClaim, in bytes, as the kubelet of a pod that mounts it sees it.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct VolumeUsage {
    pub used: u64,
    pub capacity: u64,
}

/// The use of the claim `claim` in `namespace`, from the stats summary of the kubelet that runs a pod mounting it;
/// None while no running pod mounts it, or for a volume the kubelet has no stats of, such as a block or hostPath one.
pub async fn volume(
    client: &Client,
    namespace: &str,
    claim: &str,
) -> Result<Option<VolumeUsage>, kube::Error> {
    let pods = get(
        client,
        &format!("/api/v1/namespaces/{namespace}/pods?fieldSelector=status.phase%3DRunning"),
    )
    .await?;
    let Some(node) = mounting_node(&pods, claim) else {
        return Ok(None);
    };
    let summary = get(client, &format!("/api/v1/nodes/{node}/proxy/stats/summary")).await?;
    Ok(claim_usage(&summary, namespace, claim))
}

/// The node of the first pod of the list `pods` that mounts the claim `claim`.
fn mounting_node<'a>(pods: &'a Value, claim: &str) -> Option<&'a str> {
    pods["items"].as_array()?.iter().find_map(|pod| {
        let mounts = pod["spec"]["volumes"]
            .as_array()?
            .iter()
            .any(|volume| volume["persistentVolumeClaim"]["claimName"] == claim);
        mounts.then(|| pod["spec"]["nodeName"].as_str()).flatten()
    })
}

fn claim_usage(summary: &Value, namespace: &str, claim: &str) -> Option<VolumeUsage> {
    summary["pods"]
        .as_array()?
        .iter()
        .flat_map(|pod| pod["volume"].as_array().into_iter().flatten())
        .find(|volume| {
            volume["pvcRef"]["namespace"] == namespace && volume["pvcRef"]["name"] == claim
        })
        .and_then(|volume| {
            Some(VolumeUsage {
                used: volume["usedBytes"].as_u64()?,
                capacity: volume["capacityBytes"].as_u64()?,
            })
        })
}

pub(crate) fn error_message(error: &ConnectError) -> &str {
    match error {
        ConnectError::Login { message }
        | ConnectError::Failed { message }
        | ConnectError::Conflict { message }
        | ConnectError::FieldConflict { message, .. } => message,
    }
}

pub(crate) async fn get(client: &Client, path: &str) -> Result<Value, kube::Error> {
    let request = http::Request::get(path)
        .body(Vec::new())
        .map_err(kube::Error::HttpError)?;
    client.request(request).await
}

fn node_from_api(metrics: &Value) -> Metrics {
    Metrics {
        source: Source::MetricsApi,
        usage: api_usage(&metrics["usage"]),
        containers: Vec::new(),
    }
}

fn pod_from_api(metrics: &Value) -> Metrics {
    Metrics {
        source: Source::MetricsApi,
        usage: None,
        containers: containers(&metrics["containers"], |container| {
            api_usage(&container["usage"])
        }),
    }
}

fn api_usage(usage: &Value) -> Option<Usage> {
    Some(Usage {
        cpu: usage["cpu"].as_str()?.into(),
        memory: usage["memory"].as_str()?.into(),
    })
}

/// The kubelet leaves a value out until it has two samples, so such a container is left out.
fn kubelet_usage(stats: &Value) -> Option<Usage> {
    Some(Usage {
        cpu: format!("{}n", stats["cpu"]["usageNanoCores"].as_u64()?),
        memory: stats["memory"]["workingSetBytes"].as_u64()?.to_string(),
    })
}

fn containers(list: &Value, usage: impl Fn(&Value) -> Option<Usage>) -> Vec<ContainerUsage> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|container| {
            Some(ContainerUsage {
                name: container["name"].as_str()?.into(),
                usage: usage(container)?,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_containers_of_a_pod_from_the_metrics_api() {
        let metrics = json!({ "containers": [
            { "name": "web", "usage": { "cpu": "1520318n", "memory": "41236Ki" } },
            { "name": "sidecar", "usage": { "cpu": "0", "memory": "512Ki" } },
        ] });
        let read = pod_from_api(&metrics);
        assert_eq!(read.source, Source::MetricsApi);
        assert_eq!(read.usage, None);
        assert_eq!(read.containers.len(), 2);
        assert_eq!(
            read.containers[0].usage,
            Usage {
                cpu: "1520318n".into(),
                memory: "41236Ki".into()
            }
        );
    }

    #[test]
    fn leaves_out_a_container_the_kubelet_has_no_sample_of() {
        let stats = json!([
            { "name": "web", "cpu": { "usageNanoCores": 2000000 }, "memory": { "workingSetBytes": 1048576 } },
            { "name": "starting", "cpu": {}, "memory": { "workingSetBytes": 4096 } },
        ]);
        assert_eq!(
            containers(&stats, kubelet_usage),
            [ContainerUsage {
                name: "web".into(),
                usage: Usage {
                    cpu: "2000000n".into(),
                    memory: "1048576".into()
                }
            }]
        );
    }

    #[test]
    fn reads_the_use_of_a_claim_from_the_pod_that_mounts_it() {
        let pods = json!({ "items": [
            { "spec": { "nodeName": "a", "volumes": [{ "name": "tmp", "emptyDir": {} }] } },
            { "spec": { "nodeName": "b", "volumes": [{ "name": "data", "persistentVolumeClaim": { "claimName": "data" } }] } },
        ] });
        assert_eq!(mounting_node(&pods, "data"), Some("b"));
        assert_eq!(mounting_node(&pods, "logs"), None);

        let summary = json!({ "pods": [
            { "volume": [{ "name": "tmp", "usedBytes": 1 }] },
            { "volume": [
                { "name": "other", "usedBytes": 5, "capacityBytes": 10, "pvcRef": { "name": "data", "namespace": "staging" } },
                { "name": "data", "usedBytes": 300, "capacityBytes": 1000, "pvcRef": { "name": "data", "namespace": "apps" } },
            ] },
        ] });
        assert_eq!(
            claim_usage(&summary, "apps", "data"),
            Some(VolumeUsage {
                used: 300,
                capacity: 1000
            })
        );
        assert_eq!(claim_usage(&summary, "apps", "logs"), None);
    }
}
