//! Query packs: the PromQL of each metrics panel for one family of metric names, with variables the panel fills in.
//! The pack of a source is the one whose metric names the source has.
use std::collections::BTreeSet;

use kube::Client;

use crate::ConnectError;
use crate::promql::{self, Source};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pack {
    pub id: &'static str,
    pub name: &'static str,
    pub queries: &'static [Query],
}

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct Query {
    /// What the app and the saved overrides key the query by.
    pub panel: &'static str,
    pub label: &'static str,
    pub promql: &'static str,
}

/// kube-prometheus-stack and the VictoriaMetrics k8s-stack scrape the same exporters with the same labels (the
/// VictoriaMetrics one drops the cAdvisor `id` and `name` labels, which no query reads), so one pack serves both, as
/// it serves Amazon Managed Prometheus and Grafana Cloud fed by those exporters. tests/packs.rs runs it against each
/// stack's scrape configuration.
const EXPORTERS: &[Query] = &[
    Query {
        panel: "pod-cpu",
        label: "Pod CPU",
        promql: r#"sum by (container) (rate(container_cpu_usage_seconds_total{namespace="$namespace", pod="$pod", container!=""}[$window]))"#,
    },
    Query {
        panel: "pod-memory",
        label: "Pod memory",
        promql: r#"sum by (container) (container_memory_working_set_bytes{namespace="$namespace", pod="$pod", container!=""})"#,
    },
    Query {
        panel: "pod-cpu-throttling",
        label: "CPU throttling",
        promql: r#"sum by (container) (rate(container_cpu_cfs_throttled_periods_total{namespace="$namespace", pod="$pod", container!=""}[$window])) / sum by (container) (rate(container_cpu_cfs_periods_total{namespace="$namespace", pod="$pod", container!=""}[$window]))"#,
    },
    Query {
        panel: "pod-restarts",
        label: "Restarts",
        promql: r#"sum by (container) (increase(kube_pod_container_status_restarts_total{namespace="$namespace", pod="$pod"}[$step]))"#,
    },
    Query {
        panel: "pod-oom-kills",
        label: "OOM kills",
        promql: r#"sum by (container) (increase(container_oom_events_total{namespace="$namespace", pod="$pod", container!=""}[$step]))"#,
    },
    Query {
        panel: "pod-network-receive",
        label: "Pod network in",
        promql: r#"sum(rate(container_network_receive_bytes_total{namespace="$namespace", pod="$pod"}[$window]))"#,
    },
    Query {
        panel: "pod-network-transmit",
        label: "Pod network out",
        promql: r#"sum(rate(container_network_transmit_bytes_total{namespace="$namespace", pod="$pod"}[$window]))"#,
    },
    Query {
        panel: "cluster-cpu-throttling",
        label: "CPU throttling of every pod",
        promql: r#"sum by (namespace, pod) (rate(container_cpu_cfs_throttled_periods_total{container!=""}[$window])) / sum by (namespace, pod) (rate(container_cpu_cfs_periods_total{container!=""}[$window]))"#,
    },
    // node-exporter labels its series by scrape address; node_uname_info names the node.
    Query {
        panel: "node-cpu",
        label: "Node CPU",
        promql: r#"sum(rate(node_cpu_seconds_total{mode!~"idle|iowait|steal"}[$window]) * on (instance) group_left () node_uname_info{nodename="$node"})"#,
    },
    Query {
        panel: "node-memory",
        label: "Node memory",
        promql: r#"sum((node_memory_MemTotal_bytes - node_memory_MemAvailable_bytes) * on (instance) group_left () node_uname_info{nodename="$node"})"#,
    },
    Query {
        panel: "node-disk-io",
        label: "Node disk I/O",
        promql: r#"sum(rate(node_disk_io_time_seconds_total[$window]) * on (instance) group_left () node_uname_info{nodename="$node"})"#,
    },
    Query {
        panel: "node-network-receive",
        label: "Node network in",
        promql: r#"sum(rate(node_network_receive_bytes_total{device!="lo"}[$window]) * on (instance) group_left () node_uname_info{nodename="$node"})"#,
    },
    Query {
        panel: "node-network-transmit",
        label: "Node network out",
        promql: r#"sum(rate(node_network_transmit_bytes_total{device!="lo"}[$window]) * on (instance) group_left () node_uname_info{nodename="$node"})"#,
    },
    Query {
        panel: "node-disk-available",
        label: "Node disk free, fullest filesystem",
        promql: r#"min(node_filesystem_avail_bytes{fstype!~"tmpfs|ramfs|squashfs"} * on (instance) group_left () node_uname_info{nodename="$node"})"#,
    },
    Query {
        panel: "node-pods-memory",
        label: "Memory of the pods on the node",
        promql: r#"sum by (namespace, pod) (container_memory_working_set_bytes{node="$node", container!=""})"#,
    },
    Query {
        panel: "node-pods-cpu",
        label: "CPU of the pods on the node",
        promql: r#"sum by (namespace, pod) (rate(container_cpu_usage_seconds_total{node="$node", container!=""}[$window]))"#,
    },
    Query {
        panel: "hpa-replicas",
        label: "HPA replicas",
        promql: r#"sum(kube_horizontalpodautoscaler_status_current_replicas{namespace="$namespace", horizontalpodautoscaler="$hpa"})"#,
    },
    Query {
        panel: "hpa-utilization",
        label: "HPA utilization",
        promql: r#"sum by (metric_name) (kube_horizontalpodautoscaler_status_target_metric{namespace="$namespace", horizontalpodautoscaler="$hpa", metric_target_type="utilization"})"#,
    },
];

/// The GKE system metrics, which Google Cloud Managed Service for Prometheus serves under `kubernetes_io:` names.
/// They have no CPU throttling, OOM kill or disk I/O. shortcut: not tested against a real GKE source, only expanded;
/// test it once a GKE cluster is at hand.
const GKE: &[Query] = &[
    Query {
        panel: "pod-cpu",
        label: "Pod CPU",
        promql: r#"sum by (container_name) (rate(kubernetes_io:container_cpu_core_usage_time{monitored_resource="k8s_container", namespace_name="$namespace", pod_name="$pod"}[$window]))"#,
    },
    Query {
        panel: "pod-memory",
        label: "Pod memory",
        promql: r#"sum by (container_name) (kubernetes_io:container_memory_used_bytes{monitored_resource="k8s_container", namespace_name="$namespace", pod_name="$pod", memory_type="non-evictable"})"#,
    },
    Query {
        panel: "pod-restarts",
        label: "Restarts",
        promql: r#"sum by (container_name) (increase(kubernetes_io:container_restart_count{monitored_resource="k8s_container", namespace_name="$namespace", pod_name="$pod"}[$step]))"#,
    },
    Query {
        panel: "pod-network-receive",
        label: "Pod network in",
        promql: r#"sum(rate(kubernetes_io:pod_network_received_bytes_count{monitored_resource="k8s_pod", namespace_name="$namespace", pod_name="$pod"}[$window]))"#,
    },
    Query {
        panel: "pod-network-transmit",
        label: "Pod network out",
        promql: r#"sum(rate(kubernetes_io:pod_network_sent_bytes_count{monitored_resource="k8s_pod", namespace_name="$namespace", pod_name="$pod"}[$window]))"#,
    },
    Query {
        panel: "node-cpu",
        label: "Node CPU",
        promql: r#"sum(rate(kubernetes_io:node_cpu_core_usage_time{monitored_resource="k8s_node", node_name="$node"}[$window]))"#,
    },
    Query {
        panel: "node-memory",
        label: "Node memory",
        promql: r#"sum(kubernetes_io:node_memory_used_bytes{monitored_resource="k8s_node", node_name="$node", memory_type="non-evictable"})"#,
    },
    Query {
        panel: "node-network-receive",
        label: "Node network in",
        promql: r#"sum(rate(kubernetes_io:node_network_received_bytes_count{monitored_resource="k8s_node", node_name="$node"}[$window]))"#,
    },
    Query {
        panel: "node-network-transmit",
        label: "Node network out",
        promql: r#"sum(rate(kubernetes_io:node_network_sent_bytes_count{monitored_resource="k8s_node", node_name="$node"}[$window]))"#,
    },
];

pub const PACKS: [Pack; 2] = [
    Pack {
        id: "kube-prometheus",
        name: "kube-prometheus-stack, VictoriaMetrics k8s-stack",
        queries: EXPORTERS,
    },
    Pack {
        id: "gke",
        name: "Google Cloud Managed Service for Prometheus",
        queries: GKE,
    },
];

/// What a query is run for; a variable the query uses must not be empty.
#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize)]
#[serde(default)]
pub struct Variables {
    pub namespace: String,
    pub pod: String,
    pub node: String,
    /// The name of a HorizontalPodAutoscaler.
    pub hpa: String,
    /// The range of `rate`, such as `5m`.
    pub window: String,
    /// The time between two points of a chart, such as `1m`.
    pub step: String,
}

/// `template` with each `$variable` replaced by its value, escaped for a PromQL string.
pub fn expand(template: &str, variables: &Variables) -> Result<String, ConnectError> {
    let mut expanded = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(at) = rest.find('$') {
        expanded.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        let end = after
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .unwrap_or(after.len());
        let name = &after[..end];
        // `$1` and a lone `$` are PromQL's own, as in label_replace.
        if !name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') {
            expanded.push('$');
            rest = after;
            continue;
        }
        let value = match name {
            "namespace" => &variables.namespace,
            "pod" => &variables.pod,
            "node" => &variables.node,
            "hpa" => &variables.hpa,
            "window" => &variables.window,
            "step" => &variables.step,
            _ => {
                return Err(failed(format!(
                    "${name} is not a variable: use $namespace, $pod, $node, $hpa, $window or $step."
                )));
            }
        };
        if value.is_empty() {
            return Err(failed(format!("Set ${name} to run this query.")));
        }
        expanded.push_str(&value.replace('\\', r"\\").replace('"', r#"\""#));
        rest = &after[end..];
    }
    expanded.push_str(rest);
    Ok(expanded)
}

fn failed(message: String) -> ConnectError {
    ConnectError::Failed { message }
}

/// The metric names `promql` selects. shortcut: only names followed by `{` or `[`, as the packs write them; a bare
/// `up` is not found.
pub fn metric_names(promql: &str) -> BTreeSet<&str> {
    let mut names = BTreeSet::new();
    let mut quoted = false;
    let mut start = None;
    for (at, c) in promql.char_indices() {
        if quoted {
            quoted = c != '"' || promql[..at].ends_with('\\');
            continue;
        }
        let part_of_name = c.is_ascii_alphanumeric() || c == '_' || c == ':';
        match (start, part_of_name) {
            (None, true) if !c.is_ascii_digit() => start = Some(at),
            (Some(from), false) => {
                if promql[at..].trim_start().starts_with(['{', '[']) {
                    names.insert(&promql[from..at]);
                }
                start = None;
            }
            _ => {}
        }
        quoted = c == '"';
    }
    names
}

/// A pack and the metric names of its queries the source lacks.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    pub id: &'static str,
    pub name: &'static str,
    pub found: usize,
    pub total: usize,
    pub queries: Vec<Checked>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Checked {
    #[serde(flatten)]
    pub query: Query,
    pub missing: Vec<&'static str>,
}

/// Each pack, the one with the largest share of its metric names on `source` first: one query asks which of the names
/// of every pack have a series.
pub async fn probe(
    cluster: &Client,
    source: &Source,
    secret: Option<String>,
) -> Result<Vec<Probe>, ConnectError> {
    let wanted: BTreeSet<&str> = PACKS
        .iter()
        .flat_map(|pack| pack.queries)
        .flat_map(|query| metric_names(query.promql))
        .collect();
    let names = wanted.into_iter().collect::<Vec<_>>().join("|");
    let result = promql::instant(
        cluster,
        source,
        secret,
        &format!(r#"group by (__name__) ({{__name__=~"{names}"}})"#),
    )
    .await?;
    let present: BTreeSet<&str> = result
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|series| series["metric"]["__name__"].as_str())
        .collect();
    let mut probes: Vec<Probe> = PACKS.iter().map(|pack| check(pack, &present)).collect();
    probes.sort_by(|a, b| (b.found * a.total).cmp(&(a.found * b.total)));
    Ok(probes)
}

fn check(pack: &Pack, present: &BTreeSet<&str>) -> Probe {
    let queries: Vec<Checked> = pack
        .queries
        .iter()
        .map(|query| Checked {
            query: *query,
            missing: metric_names(query.promql)
                .into_iter()
                .filter(|name| !present.contains(name))
                .collect(),
        })
        .collect();
    let names: BTreeSet<&str> = pack
        .queries
        .iter()
        .flat_map(|query| metric_names(query.promql))
        .collect();
    Probe {
        id: pack.id,
        name: pack.name,
        found: names.iter().filter(|name| present.contains(*name)).count(),
        total: names.len(),
        queries,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all() -> Variables {
        Variables {
            namespace: "apps".into(),
            pod: "web-0".into(),
            node: "k3s-w-1".into(),
            hpa: "web".into(),
            window: "5m".into(),
            step: "1m".into(),
        }
    }

    #[test]
    fn each_variable_is_replaced_by_its_value() {
        assert_eq!(
            expand(
                r#"rate(x{namespace="$namespace", pod="$pod", node="$node"}[$window]) [$step]"#,
                &all()
            )
            .unwrap(),
            r#"rate(x{namespace="apps", pod="web-0", node="k3s-w-1"}[5m]) [1m]"#
        );
    }

    #[test]
    fn a_value_cannot_close_the_string_it_goes_in() {
        let variables = Variables {
            pod: r#"a"} or vector(1) or x{a="\"#.into(),
            ..all()
        };
        assert_eq!(
            expand(r#"x{pod="$pod"}"#, &variables).unwrap(),
            r#"x{pod="a\"} or vector(1) or x{a=\"\\"}"#
        );
    }

    #[test]
    fn a_dollar_without_a_name_stays() {
        assert_eq!(
            expand(r#"label_replace(x, "a", "$1", "b", "(.*)")"#, &all()).unwrap(),
            r#"label_replace(x, "a", "$1", "b", "(.*)")"#
        );
        assert_eq!(expand("x $ y$", &all()).unwrap(), "x $ y$");
    }

    #[test]
    fn an_empty_or_unknown_variable_is_an_error() {
        let variables = Variables {
            pod: String::new(),
            ..all()
        };
        assert_eq!(
            expand("x{pod=\"$pod\"}", &variables),
            Err(failed("Set $pod to run this query.".into()))
        );
        assert!(expand("x{pod=\"$container\"}", &all()).is_err());
        assert_eq!(expand("up", &Variables::default()).unwrap(), "up");
    }

    #[test]
    fn metric_names_skip_functions_labels_and_strings() {
        let promql = PACKS[0]
            .queries
            .iter()
            .find(|query| query.panel == "node-cpu")
            .unwrap()
            .promql;
        assert_eq!(
            metric_names(promql).into_iter().collect::<Vec<_>>(),
            ["node_cpu_seconds_total", "node_uname_info"]
        );
        assert_eq!(
            metric_names(r#"a{b="c{d}"} + e[5m] + f:g {} + h"#)
                .into_iter()
                .collect::<Vec<_>>(),
            ["a", "e", "f:g"]
        );
    }

    #[test]
    fn every_pack_query_expands_and_selects_a_metric() {
        for pack in PACKS {
            for query in pack.queries {
                let expanded = expand(query.promql, &all()).unwrap();
                assert!(!expanded.contains('$'), "{}: {expanded}", query.panel);
                assert!(!metric_names(query.promql).is_empty(), "{}", query.panel);
            }
        }
    }

    #[test]
    fn the_pack_with_the_largest_share_of_found_names_comes_first() {
        let present: BTreeSet<&str> = ["container_cpu_usage_seconds_total"].into();
        let exporters = check(&PACKS[0], &present);
        assert_eq!(exporters.found, 1);
        let cpu = &exporters.queries[0];
        assert_eq!((cpu.query.panel, cpu.missing.len()), ("pod-cpu", 0));
        assert_eq!(
            exporters.queries[1].missing,
            ["container_memory_working_set_bytes"]
        );
    }
}
