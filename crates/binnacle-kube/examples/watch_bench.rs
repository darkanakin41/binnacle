//! Benchmark, not product code: KUBECONFIG=<file> cargo run --release --example watch_bench
//! Opens views on the bench namespaces through the watch manager, closes them, waits out the linger time, and prints
//! one JSON object with the watches the API server counts as open before, during and after.
use std::time::Duration;

use binnacle_kube::{Kubeconfig, Update, WatchManager, WatchSettings};
use kube::Client;
use serde_json::json;

/// Namespaced pod and ConfigMap watches open on the API server. Cluster-wide ones are the controllers', so they are
/// left out; the views below all watch one namespace.
async fn server_watches(client: &Client) -> anyhow::Result<u64> {
    let request = http::Request::get("/metrics").body(Vec::new())?;
    let metrics = client.request_text(request).await?;
    Ok(metrics
        .lines()
        .filter(|line| {
            line.starts_with("apiserver_longrunning_requests{")
                && line.contains(r#"scope="namespace""#)
                && line.contains(r#"verb="WATCH""#)
                && (line.contains(r#"resource="pods""#)
                    || line.contains(r#"resource="configmaps""#))
        })
        .filter_map(|line| line.rsplit(' ').next()?.parse::<u64>().ok())
        .sum())
}

fn fail(error: binnacle_kube::ConnectError) -> anyhow::Error {
    anyhow::anyhow!("{error:?}")
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // An explicit kubeconfig keeps the bench off the user's own clusters.
    let kubeconfig = Kubeconfig::read_from(std::env::var("KUBECONFIG")?)?;
    let context = kubeconfig.current_context.clone().unwrap_or_default();
    let settings = WatchSettings::default();
    let linger = settings.linger;
    let manager = WatchManager::new(kubeconfig, Default::default(), settings);
    let client = manager.client(&context).await.map_err(fail)?;
    let kinds = manager.kinds(&context).await.map_err(fail)?;
    let resource = |kind: &str| {
        kinds
            .iter()
            .find(|k| k.resource.kind == kind)
            .map(|k| k.resource.clone())
            .ok_or_else(|| anyhow::anyhow!("the cluster does not serve {kind}"))
    };

    let before = server_watches(&client).await?;
    // Three views share the pod watch; each of the 50 ConfigMap namespaces gets one.
    let mut targets = vec![(resource("Pod")?, "bench-5k".to_owned()); 3];
    let config_maps = resource("ConfigMap")?;
    targets.extend((1..=50).map(|i| (config_maps.clone(), format!("bench-objects-{i:02}"))));
    let mut views = Vec::new();
    for (resource, namespace) in &targets {
        let mut view = manager
            .subscribe(&context, resource, Some(namespace))
            .await
            .map_err(fail)?;
        match view.updates.recv().await {
            Some(Update::Page(_)) => views.push(view),
            other => anyhow::bail!("{namespace}: expected a page, got {other:?}"),
        }
    }
    // The watch request follows the last page; give the server time to count it.
    tokio::time::sleep(Duration::from_secs(2)).await;
    let during = server_watches(&client).await?;
    let manager_watches = manager.open_watches();

    drop(views);
    tokio::time::sleep(linger + Duration::from_secs(2)).await;
    let after = server_watches(&client).await?;

    println!(
        "{}",
        json!({
            "views": targets.len(),
            "manager_watches": manager_watches,
            "server_watches_opened": during.saturating_sub(before),
            "manager_watches_after_linger": manager.open_watches(),
            "left_open": after.saturating_sub(before),
        })
    );
    Ok(())
}
