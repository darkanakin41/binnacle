//! Tests of the query packs against the Prometheus and the VictoriaMetrics of e2e/fixtures/promql.yaml, which scrape
//! as kube-prometheus-stack and the VictoriaMetrics k8s-stack do, at the exporter versions the fixture and the Makefile
//! pin (see tests/auth.rs for how `make it` runs them). A version bump that renames a metric or a label fails here.
use std::time::Duration;

use binnacle_kube::packs::{self, PACKS, Variables};
use binnacle_kube::promql::{self, Source};
use binnacle_kube::{Kubeconfig, client};
use k8s_openapi::api::core::v1::Pod;
use kube::api::{Api, ListParams};
use kube::{Client, ResourceExt};

async fn admin() -> Client {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap()
}

/// The queries of the kube-prometheus pack that return no series for the backend's own pod and node, or fail.
async fn failures(client: &Client, source: &Source, variables: &Variables) -> Vec<String> {
    let pack = PACKS
        .iter()
        .find(|pack| pack.id == "kube-prometheus")
        .unwrap();
    let mut failures = Vec::new();
    let probes = packs::probe(client, source, None).await.unwrap();
    if probes[0].id != pack.id || probes[0].found != probes[0].total {
        failures.push(format!("probe: {probes:?}"));
    }
    for query in pack.queries {
        let expanded = packs::expand(query.promql, variables).unwrap();
        match promql::query(client, source, None, &expanded).await {
            Ok(answer) if answer.series > 0 => {}
            answer => failures.push(format!("{}: {answer:?}", query.panel)),
        }
    }
    failures
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn the_kube_prometheus_pack_answers_on_both_stacks() {
    let client = admin().await;
    for (app, port) in [("prometheus", 9090), ("victoria-metrics", 8428)] {
        let pods = Api::<Pod>::namespaced(client.clone(), "monitoring")
            .list(&ListParams::default().labels(&format!("app={app}")))
            .await
            .unwrap();
        let pod = &pods.items[0];
        let variables = Variables {
            namespace: "monitoring".into(),
            pod: pod.name_any(),
            node: pod.spec.as_ref().unwrap().node_name.clone().unwrap(),
            hpa: "prometheus".into(),
            window: "1m".into(),
            step: "5m".into(),
        };
        let source = Source::Service {
            namespace: "monitoring".into(),
            name: app.into(),
            port,
            path: String::new(),
        };
        // A fresh backend needs a few 5 s scrapes, and two samples in the window, before every query has a series.
        let mut failed = Vec::new();
        for _ in 0..40 {
            failed = failures(&client, &source, &variables).await;
            if failed.is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
        assert!(failed.is_empty(), "{app}: {failed:#?}");

        let memory = PACKS[0]
            .queries
            .iter()
            .find(|query| query.panel == "pod-memory")
            .unwrap();
        let end = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs_f64();
        let span = promql::Span {
            start: end - 300.0,
            end,
            step: 15.0,
        };
        let history = promql::range(
            &client,
            &source,
            None,
            &packs::expand(memory.promql, &variables).unwrap(),
            span,
        )
        .await
        .unwrap();
        assert!(
            history.iter().any(|series| series.points.len() > 1),
            "{app}: {history:?}"
        );
    }
}
