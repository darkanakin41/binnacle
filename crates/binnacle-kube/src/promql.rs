//! The PromQL source of a cluster, for the history of its metrics: found among the cluster's Services, and reached
//! through the API server service proxy or at a URL the user gives.
use std::collections::BTreeMap;
use std::time::Duration;

use k8s_openapi::api::core::v1::Service;
use kube::api::{Api, ListParams, ResourceExt};
use kube::{Client, Config};
use serde_json::Value;

use crate::ConnectError;
use crate::argocd::keeps_secrets;
use crate::metrics::{error_message, get};

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "via", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Source {
    /// Through the API server service proxy, with the kubeconfig credentials. `path` is what the backend serves its
    /// Prometheus API under, such as `/select/0/prometheus` for vmselect.
    Service {
        namespace: String,
        name: String,
        port: u16,
        path: String,
    },
    /// At `url`; its token or password stays in the OS keychain, so the app hands it in for each query.
    Url {
        url: String,
        auth: Auth,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        username: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Auth {
    None,
    Bearer,
    Basic,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detection {
    /// The APIService of metrics.k8s.io, None when the cluster has none.
    pub metrics_api: Option<MetricsApi>,
    /// The Services whose name a PromQL backend uses, those whose buildinfo answered first.
    pub candidates: Vec<Candidate>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricsApi {
    /// "namespace/name" of the Service behind it, None when the API server serves it itself.
    pub service: Option<String>,
    pub available: bool,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub product: String,
    pub source: Source,
    /// The version buildinfo answered; None with `error` when no port answered it.
    pub version: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub series: usize,
    /// One per series, or one without labels for a scalar.
    pub rows: Vec<Row>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Row {
    pub labels: BTreeMap<String, String>,
    /// The sample as the API wrote it; the last one of a range.
    pub value: String,
}

/// Parts of the Service names of known backends, first match wins, with the product and the path of its Prometheus API.
const KNOWN: [(&str, &str, &str); 7] = [
    ("thanos-quer", "Thanos", ""),
    ("vmselect", "VictoriaMetrics", "/select/0/prometheus"),
    ("vmsingle", "VictoriaMetrics", ""),
    ("victoria-metrics", "VictoriaMetrics", ""),
    ("mimir", "Mimir", "/prometheus"),
    ("cortex", "Cortex", "/prometheus"),
    ("prometheus", "Prometheus", ""),
];

/// A backend that never answers would otherwise hold detection for the API server's proxy timeout.
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

/// The metrics API and the PromQL backends of the cluster: each Service named like a known backend is asked for its
/// buildinfo on each of its ports.
pub async fn detect(client: &Client) -> Result<Detection, ConnectError> {
    let services = Api::<Service>::all(client.clone())
        .list(&ListParams::default())
        .await?;
    let probes = services.items.iter().filter_map(|service| {
        let name = service.name_any();
        let (_, product, path) = KNOWN.iter().find(|(part, ..)| name.contains(part))?;
        let ports: Vec<u16> = service
            .spec
            .as_ref()?
            .ports
            .iter()
            .flatten()
            .filter(|port| port.protocol.as_deref().unwrap_or("TCP") == "TCP")
            .filter_map(|port| u16::try_from(port.port).ok())
            .collect();
        let namespace = service.namespace().unwrap_or_default();
        Some(probe(client, product, namespace, name, path, ports))
    });
    let mut candidates = futures::future::join_all(probes).await;
    candidates.sort_by_key(|candidate| candidate.version.is_none());
    Ok(Detection {
        metrics_api: metrics_api(client).await?,
        candidates,
    })
}

async fn probe(
    client: &Client,
    product: &str,
    namespace: String,
    name: String,
    path: &str,
    ports: Vec<u16>,
) -> Candidate {
    let mut error = "the Service has no TCP port".to_owned();
    for &port in &ports {
        let source = Source::Service {
            namespace: namespace.clone(),
            name: name.clone(),
            port,
            path: path.into(),
        };
        let asked = tokio::time::timeout(
            PROBE_TIMEOUT,
            get(
                client,
                &format!("{}/api/v1/status/buildinfo", base(&source)),
            ),
        )
        .await;
        match asked.map(|answered| answered.map_err(ConnectError::from).and_then(data)) {
            Ok(Ok(data)) => {
                return Candidate {
                    product: product.into(),
                    source,
                    version: data["version"].as_str().map(Into::into),
                    error: None,
                };
            }
            Ok(Err(failed)) => error = error_message(&failed).into(),
            Err(_) => error = format!("no answer within {} s", PROBE_TIMEOUT.as_secs()),
        }
    }
    Candidate {
        product: product.into(),
        source: Source::Service {
            namespace,
            name,
            port: ports.first().copied().unwrap_or_default(),
            path: path.into(),
        },
        version: None,
        error: Some(error),
    }
}

async fn metrics_api(client: &Client) -> Result<Option<MetricsApi>, ConnectError> {
    let read = get(
        client,
        "/apis/apiregistration.k8s.io/v1/apiservices/v1beta1.metrics.k8s.io",
    )
    .await;
    let api = match read {
        Err(kube::Error::Api(status)) if status.code == 404 => return Ok(None),
        read => read?,
    };
    let service = &api["spec"]["service"];
    Ok(Some(MetricsApi {
        service: service["name"].as_str().map(|name| {
            format!(
                "{}/{name}",
                service["namespace"].as_str().unwrap_or_default()
            )
        }),
        available: api["status"]["conditions"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|condition| condition["type"] == "Available" && condition["status"] == "True"),
    }))
}

/// Runs the instant query `promql` against `source`; `secret` is the token or the password of a URL source.
pub async fn query(
    cluster: &Client,
    source: &Source,
    secret: Option<String>,
    promql: &str,
) -> Result<Answer, ConnectError> {
    let rows = match instant(cluster, source, secret, promql).await? {
        Value::Array(series) => series.iter().map(row).collect(),
        sample => vec![Row {
            labels: BTreeMap::new(),
            value: sample_value(&sample),
        }],
    };
    Ok(Answer {
        series: rows.len(),
        rows,
    })
}

/// The `result` of the instant query `promql`.
pub(crate) async fn instant(
    cluster: &Client,
    source: &Source,
    secret: Option<String>,
    promql: &str,
) -> Result<Value, ConnectError> {
    let encoded = form_urlencoded::Serializer::new(String::new())
        .append_pair("query", promql)
        .finish();
    ask(cluster, source, secret, &format!("query?{encoded}")).await
}

/// The time span of a range query, in Unix seconds.
#[derive(Debug, Clone, Copy, PartialEq, serde::Deserialize)]
pub struct Span {
    pub start: f64,
    pub end: f64,
    pub step: f64,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Series {
    pub labels: BTreeMap<String, String>,
    /// `[time, value]` pairs, time in Unix seconds; a value the API wrote as NaN or Inf is left out.
    pub points: Vec<(f64, f64)>,
}

/// Runs the range query `promql` against `source` over `span`.
pub async fn range(
    cluster: &Client,
    source: &Source,
    secret: Option<String>,
    promql: &str,
    span: Span,
) -> Result<Vec<Series>, ConnectError> {
    let encoded = form_urlencoded::Serializer::new(String::new())
        .append_pair("query", promql)
        .append_pair("start", &span.start.to_string())
        .append_pair("end", &span.end.to_string())
        .append_pair("step", &span.step.to_string())
        .finish();
    let result = ask(cluster, source, secret, &format!("query_range?{encoded}")).await?;
    Ok(result
        .as_array()
        .into_iter()
        .flatten()
        .map(series)
        .collect())
}

/// The `result` of the API call `call`, such as `query?query=up`.
async fn ask(
    cluster: &Client,
    source: &Source,
    secret: Option<String>,
    call: &str,
) -> Result<Value, ConnectError> {
    let client = match source {
        Source::Service { .. } => cluster.clone(),
        Source::Url {
            url,
            auth,
            username,
        } => direct(url, *auth, username.clone(), secret)?,
    };
    let answer = data(get(&client, &format!("{}/api/v1/{call}", base(source))).await?)?;
    Ok(answer["result"].clone())
}

fn series(series: &Value) -> Series {
    Series {
        labels: row(series).labels,
        points: series["values"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|sample| {
                let value: f64 = sample_value(sample).parse().ok()?;
                value.is_finite().then_some((sample[0].as_f64()?, value))
            })
            .collect(),
    }
}

fn row(series: &Value) -> Row {
    let labels = series["metric"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(name, value)| (name.clone(), value.as_str().unwrap_or_default().to_owned()))
        .collect();
    let sample = match series["values"].as_array() {
        Some(values) => values.last().cloned().unwrap_or_default(),
        None => series["value"].clone(),
    };
    Row {
        labels,
        value: sample_value(&sample),
    }
}

/// The value of a `[time, "value"]` sample.
fn sample_value(sample: &Value) -> String {
    sample[1].as_str().unwrap_or_default().to_owned()
}

/// The path of the Prometheus API of `source`, relative to the client that reaches it.
fn base(source: &Source) -> String {
    match source {
        Source::Service {
            namespace,
            name,
            port,
            path,
        } => format!("/api/v1/namespaces/{namespace}/services/{name}:{port}/proxy{path}"),
        Source::Url { .. } => String::new(),
    }
}

/// A client of the URL itself, whose path prefixes every request. A source with a token or password must keep it unread
/// on the way, as the Argo CD API must.
fn direct(
    url: &str,
    auth: Auth,
    username: Option<String>,
    secret: Option<String>,
) -> Result<Client, ConnectError> {
    let uri: http::Uri = url
        .trim_end_matches('/')
        .parse()
        .map_err(|_| ConnectError::Failed {
            message: format!("{url} is not a URL"),
        })?;
    if auth != Auth::None && !keeps_secrets(&uri) {
        return Err(ConnectError::Failed {
            message: format!(
                "Binnacle does not send the {} of the metrics source {url} unencrypted. In Settings > Clusters > Metrics, \
                 use an https:// URL, a port forwarded to localhost, or the Service through the API server.",
                if auth == Auth::Bearer {
                    "token"
                } else {
                    "password"
                }
            ),
        });
    }
    let mut config = Config::new(uri);
    match auth {
        Auth::None => {}
        Auth::Bearer => config.auth_info.token = Some(required(secret, "token")?.into()),
        Auth::Basic => {
            config.auth_info.username = Some(username.unwrap_or_default());
            config.auth_info.password = Some(required(secret, "password")?.into());
        }
    }
    Ok(Client::try_from(config)?)
}

fn required(secret: Option<String>, what: &str) -> Result<String, ConnectError> {
    secret.ok_or_else(|| ConnectError::Failed {
        message: format!("No {what} is saved in the OS keychain for this source."),
    })
}

/// The `data` of a Prometheus API answer, or its error.
fn data(answer: Value) -> Result<Value, ConnectError> {
    match answer["status"].as_str() {
        Some("success") => Ok(answer["data"].clone()),
        _ => Err(ConnectError::Failed {
            message: answer["error"]
                .as_str()
                .unwrap_or("the answer is not from a Prometheus API")
                .into(),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_service_source_goes_through_the_service_proxy() {
        let source = Source::Service {
            namespace: "monitoring".into(),
            name: "vmselect-vm".into(),
            port: 8481,
            path: "/select/0/prometheus".into(),
        };
        assert_eq!(
            base(&source),
            "/api/v1/namespaces/monitoring/services/vmselect-vm:8481/proxy/select/0/prometheus"
        );
    }

    #[test]
    fn a_source_reads_as_the_settings_save_it() {
        let source: Source = serde_json::from_value(
            json!({ "via": "url", "url": "https://prom.example.com", "auth": "basic", "username": "me" }),
        )
        .unwrap();
        assert_eq!(
            source,
            Source::Url {
                url: "https://prom.example.com".into(),
                auth: Auth::Basic,
                username: Some("me".into())
            }
        );
    }

    #[tokio::test]
    async fn a_token_or_password_goes_only_to_https_or_this_computer() {
        let refusal = |url: &str, auth| match direct(url, auth, None, Some("s".into())) {
            Err(ConnectError::Failed { message }) => Some(message),
            Err(other) => panic!("{other:?}"),
            Ok(_) => None,
        };
        let in_cluster = "http://prometheus.monitoring.svc:9090";
        for auth in [Auth::Bearer, Auth::Basic] {
            for url in ["https://prom.example.com", "http://localhost:9090/prom"] {
                assert_eq!(refusal(url, auth), None);
            }
            assert!(refusal("prom.example.com:9090", auth).is_some());
            assert!(refusal(in_cluster, auth).is_some());
        }
        assert_eq!(refusal(in_cluster, Auth::None), None);
        assert_eq!(
            refusal(in_cluster, Auth::Bearer).unwrap(),
            "Binnacle does not send the token of the metrics source http://prometheus.monitoring.svc:9090 unencrypted. \
             In Settings > Clusters > Metrics, use an https:// URL, a port forwarded to localhost, or the Service \
             through the API server."
        );
    }

    #[test]
    fn a_series_reads_as_its_labels_and_last_sample() {
        let vector = json!({ "metric": { "container": "app" }, "value": [1, "0.5"] });
        let matrix = json!({ "metric": {}, "values": [[1, "1"], [2, "3"]] });
        assert_eq!(
            row(&vector),
            Row {
                labels: [("container".into(), "app".into())].into(),
                value: "0.5".into()
            }
        );
        assert_eq!(row(&matrix).value, "3");
    }

    #[test]
    fn a_range_series_keeps_its_finite_points() {
        let matrix =
            json!({ "metric": { "pod": "web" }, "values": [[1, "1"], [2.5, "NaN"], [4, "2e3"]] });
        assert_eq!(
            series(&matrix),
            Series {
                labels: [("pod".into(), "web".into())].into(),
                points: vec![(1.0, 1.0), (4.0, 2000.0)]
            }
        );
    }

    #[test]
    fn an_error_answer_gives_its_message() {
        let error =
            data(json!({ "status": "error", "errorType": "bad_data", "error": "parse error" }));
        assert_eq!(
            error,
            Err(ConnectError::Failed {
                message: "parse error".into()
            })
        );
    }
}
