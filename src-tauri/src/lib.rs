use std::collections::HashMap;

use binnacle_kube::{ClusterEntry, ConnectError, ConnectionOverride, Kubeconfig, cluster_entries};
use tauri::Manager;

pub mod table;

/// Reads the kubeconfig the way kubectl does, honouring KUBECONFIG.
#[tauri::command]
fn list_clusters() -> Result<Vec<ClusterEntry>, String> {
    Kubeconfig::read()
        .map(|config| cluster_entries(&config))
        .map_err(|error| error.to_string())
}

/// Connects to a context and returns its Kubernetes version. After a failed exec plugin login, calling it again runs
/// the plugin again.
#[tauri::command]
async fn connect_cluster(app: tauri::AppHandle, context: String) -> Result<String, ConnectError> {
    let overrides = connection_override(&app, &context)?;
    let client = binnacle_kube::client(&Kubeconfig::read()?, &context, &overrides).await?;
    Ok(client.apiserver_version().await?.git_version)
}

/// The user's overrides for a context, from `connections.json` in the app config directory: an object keyed by
/// context name. The app never writes them to the kubeconfig.
fn connection_override(
    app: &tauri::AppHandle,
    context: &str,
) -> Result<ConnectionOverride, ConnectError> {
    let path = app.path().app_config_dir()?.join("connections.json");
    match std::fs::read(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Ok(ConnectionOverride::default())
        }
        Err(error) => Err(error.into()),
        Ok(bytes) => Ok(
            serde_json::from_slice::<HashMap<String, ConnectionOverride>>(&bytes)?
                .remove(context)
                .unwrap_or_default(),
        ),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(table::TableViews::default())
        .setup(|app| {
            table::flush_every_batch(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_clusters,
            connect_cluster,
            table::open_table,
            table::table_window,
            table::close_table
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    #[test]
    fn main_window_is_titled_binnacle() {
        let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        assert_eq!(context.config().app.windows[0].title, "Binnacle");
    }
}
