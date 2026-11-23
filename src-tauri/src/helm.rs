//! The Helm releases of a context, through the `helm` binary set in Settings > Clusters > Helm.
use binnacle_kube::helm::{Helm, Release, Revision};
use binnacle_kube::{ConnectError, WatchManager};
use tauri::Manager;

/// The helm of `context`: its binary from `clusters.json`, else `helm` on the PATH, with the kubeconfig files and the
/// connection overrides and the impersonation the app uses.
fn helm(app: &tauri::AppHandle, context: &str) -> Result<Helm, ConnectError> {
    let failed = |message| ConnectError::Failed { message };
    let settings = crate::load_config(app, crate::CLUSTERS_FILE).map_err(failed)?;
    let added: Vec<String> = crate::read_json(app, crate::KUBECONFIGS_FILE).map_err(failed)?;
    Ok(Helm {
        binary: binary(&settings, context),
        kubeconfig: binnacle_kube::helm::kubeconfig_env(&added),
        context: context.to_string(),
        overrides: crate::connection_override(app, context)?,
        impersonation: app.state::<WatchManager>().impersonation(context),
    })
}

fn binary(clusters: &serde_json::Value, context: &str) -> String {
    match clusters[context]["helm"]["binary"].as_str().map(str::trim) {
        Some(path) if !path.is_empty() => path.to_string(),
        _ => "helm".to_string(),
    }
}

#[tauri::command]
pub async fn helm_releases(
    app: tauri::AppHandle,
    context: String,
) -> Result<Vec<Release>, ConnectError> {
    helm(&app, &context)?.list().await
}

#[tauri::command]
pub async fn helm_values(
    app: tauri::AppHandle,
    context: String,
    namespace: String,
    name: String,
) -> Result<String, ConnectError> {
    helm(&app, &context)?.values(&namespace, &name).await
}

#[tauri::command]
pub async fn helm_history(
    app: tauri::AppHandle,
    context: String,
    namespace: String,
    name: String,
) -> Result<Vec<Revision>, ConnectError> {
    helm(&app, &context)?.history(&namespace, &name).await
}

/// Upgrades a release, after the webview confirmed it. Refused in read-only mode.
#[tauri::command]
pub async fn helm_upgrade(
    app: tauri::AppHandle,
    context: String,
    namespace: String,
    name: String,
    chart: String,
    version: String,
    values: String,
) -> Result<(), ConnectError> {
    crate::refuse_read_only(&app, &context)?;
    helm(&app, &context)?
        .upgrade(&namespace, &name, &chart, &version, &values)
        .await
}

/// Rolls a release back to `revision`, after the webview confirmed it. Refused in read-only mode.
#[tauri::command]
pub async fn helm_rollback(
    app: tauri::AppHandle,
    context: String,
    namespace: String,
    name: String,
    revision: u32,
) -> Result<(), ConnectError> {
    crate::refuse_read_only(&app, &context)?;
    helm(&app, &context)?
        .rollback(&namespace, &name, revision)
        .await
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_binary_comes_from_the_helm_settings_of_the_context_else_the_path() {
        let clusters = serde_json::json!({
            "lab": { "helm": { "binary": " /opt/helm/bin/helm " } },
            "blank": { "helm": { "binary": "" } },
        });
        assert_eq!(super::binary(&clusters, "lab"), "/opt/helm/bin/helm");
        assert_eq!(super::binary(&clusters, "blank"), "helm");
        assert_eq!(super::binary(&clusters, "unknown"), "helm");
    }
}
