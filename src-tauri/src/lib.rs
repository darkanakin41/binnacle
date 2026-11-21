use std::collections::HashMap;

use binnacle_kube::{
    ClusterEntry, ConnectError, ConnectionOverride, Kubeconfig, WatchManager, cluster_entries,
};
use tauri::{Manager, State};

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

/// The kinds of a context the sidebar shows: the ones it serves with list and watch, each locked when RBAC denies the
/// user a list in the namespace of the context.
#[tauri::command]
async fn sidebar_kinds(
    watches: State<'_, WatchManager>,
    context: String,
) -> Result<Vec<serde_json::Value>, ConnectError> {
    let client = watches.client(&context).await?;
    let kinds = watches.kinds(&context).await?;
    let allowed =
        binnacle_kube::access::list_allowed(&client, client.default_namespace(), &kinds).await?;
    Ok(kinds
        .iter()
        .zip(allowed)
        .map(|(kind, allowed)| {
            let resource = &kind.resource;
            serde_json::json!({
                "group": resource.group,
                "kind": resource.kind,
                "plural": resource.plural,
                "locked": !allowed,
            })
        })
        .collect())
}

/// The objects of a context whose name contains `text`, for the command palette. `kinds` are "<API group>/<Kind>"
/// ids; the ones the context does not serve are skipped.
#[tauri::command]
async fn search_resources(
    watches: State<'_, WatchManager>,
    context: String,
    kinds: Vec<String>,
    namespace: Option<String>,
    text: String,
) -> Result<Vec<binnacle_kube::search::Found>, ConnectError> {
    let client = watches.client(&context).await?;
    let wanted: Vec<_> = watches
        .kinds(&context)
        .await?
        .iter()
        .filter(|kind| kinds.contains(&format!("{}/{}", kind.resource.group, kind.resource.kind)))
        .cloned()
        .collect();
    binnacle_kube::search::find(&client, &wanted, namespace.as_deref(), &text, 50).await
}

/// The user's overrides for a context, from `connections.json` in the app config directory: an object keyed by
/// context name. The app never writes them to the kubeconfig.
fn connection_override(
    app: &tauri::AppHandle,
    context: &str,
) -> Result<ConnectionOverride, ConnectError> {
    Ok(connection_overrides(app)?
        .remove(context)
        .unwrap_or_default())
}

fn connection_overrides(
    app: &tauri::AppHandle,
) -> Result<HashMap<String, ConnectionOverride>, ConnectError> {
    let path = app.path().app_config_dir()?.join("connections.json");
    match std::fs::read(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(HashMap::new()),
        Err(error) => Err(error.into()),
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
    }
}

/// Saves the Settings > Appearance theme to `theme.json` in the app config directory.
#[tauri::command]
fn save_theme(app: tauri::AppHandle, theme: String) -> Result<(), String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let json = serde_json::to_vec(&theme).map_err(|error| error.to_string())?;
    std::fs::write(dir.join(THEME_FILE), json).map_err(|error| error.to_string())
}

const THEME_FILE: &str = "theme.json";

/// Hands the saved theme to the page before its own scripts run, so index.html applies it before the first paint.
/// Serialising it as JSON keeps the file content from becoming code.
fn theme_script(app: &tauri::App) -> String {
    let saved = app
        .path()
        .app_config_dir()
        .ok()
        .and_then(|dir| std::fs::read(dir.join(THEME_FILE)).ok())
        .and_then(|bytes| serde_json::from_slice::<String>(&bytes).ok());
    format!(
        "window.__BINNACLE_THEME__ = {};",
        serde_json::Value::from(saved)
    )
}

/// The workspace layouts from `layouts.json` in the app config directory, or null before the first save. The webview
/// owns their shape.
#[tauri::command]
fn load_layouts(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    load_config(&app, "layouts.json")
}

/// Not async, so it runs on the main thread and saves land in the order the webview sends them.
#[tauri::command]
fn save_layouts(app: tauri::AppHandle, layouts: serde_json::Value) -> Result<(), String> {
    save_config(&app, "layouts.json", &layouts)
}

/// The Settings > Clusters identity and defaults of every context, keyed by context, from `clusters.json` in the app
/// config directory, or null before the first save. The webview owns their shape.
#[tauri::command]
fn load_cluster_settings(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    load_config(&app, "clusters.json")
}

/// Not async, so saves land in the order the webview sends them.
#[tauri::command]
fn save_cluster_settings(app: tauri::AppHandle, settings: serde_json::Value) -> Result<(), String> {
    save_config(&app, "clusters.json", &settings)
}

/// The kubeconfig the app reads, as the user would name it, and the connection overrides of every context.
#[tauri::command]
fn connection_settings(app: tauri::AppHandle) -> Result<serde_json::Value, ConnectError> {
    let kubeconfig = std::env::var("KUBECONFIG").unwrap_or_else(|_| "~/.kube/config".into());
    Ok(serde_json::json!({ "kubeconfig": kubeconfig, "overrides": connection_overrides(&app)? }))
}

/// Saves the overrides of `context` to `connections.json`, never to the kubeconfig. The views opened after it connect
/// with them. Not async, so saves land in the order the webview sends them.
#[tauri::command]
fn save_connection(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    overrides: ConnectionOverride,
) -> Result<(), ConnectError> {
    let mut all = connection_overrides(&app)?;
    if overrides == ConnectionOverride::default() {
        all.remove(&context);
    } else {
        all.insert(context.clone(), overrides.clone());
    }
    save_config(&app, "connections.json", &serde_json::to_value(all)?)
        .map_err(|message| ConnectError::Failed { message })?;
    watches.set_override(&context, overrides);
    Ok(())
}

/// The JSON in `file` of the app config directory, or null before the first save.
fn load_config(app: &tauri::AppHandle, file: &str) -> Result<serde_json::Value, String> {
    let path = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join(file);
    match std::fs::read(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(serde_json::Value::Null),
        Err(error) => Err(error.to_string()),
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
    }
}

fn save_config(
    app: &tauri::AppHandle,
    file: &str,
    value: &serde_json::Value,
) -> Result<(), String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Written aside then renamed, so a crash mid-write keeps the previous file.
    let partial = dir.join(format!("{file}.partial"));
    std::fs::write(&partial, value.to_string()).map_err(|e| e.to_string())?;
    std::fs::rename(&partial, dir.join(file)).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(table::TableViews::default())
        .setup(|app| {
            table::flush_every_batch(app.handle().clone());
            // shortcut: the kubeconfig is read once at start-up, and a broken file leaves it or the overrides empty
            // (connect_cluster reports why); rebuild the manager when the app watches the kubeconfig.
            app.manage(WatchManager::new(
                Kubeconfig::read().unwrap_or_default(),
                connection_overrides(app.handle()).unwrap_or_default(),
                Default::default(),
            ));
            // tauri.conf.json leaves the main window to this, as config windows open before setup runs.
            tauri::WebviewWindowBuilder::from_config(app.handle(), &app.config().app.windows[0])?
                .initialization_script(theme_script(app))
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_clusters,
            connect_cluster,
            sidebar_kinds,
            search_resources,
            save_theme,
            load_layouts,
            save_layouts,
            load_cluster_settings,
            save_cluster_settings,
            connection_settings,
            save_connection,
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
