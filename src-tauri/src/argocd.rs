//! The Argo CD API of each cluster: its URL, which Settings > Clusters saves in `clusters.json`, and its token, which
//! stays in the OS keychain. Rust reads both, so the token only ever goes to the saved URL.
use binnacle_kube::argocd::{self, Difference};
use binnacle_kube::{ConnectError, WatchManager};
use tauri::Manager;

use crate::{CLUSTERS_FILE, load_config, promql, refuse_read_only};

fn keychain(context: &str) -> Result<keyring::Entry, ConnectError> {
    Ok(keyring::Entry::new(
        "binnacle",
        &format!("argocd/{context}"),
    )?)
}

/// The Argo CD API URL of `context` and its token. Refused while the cluster impersonates someone: Argo CD knows the
/// user by the token alone, so it cannot act as the impersonated identity.
fn connection(app: &tauri::AppHandle, context: &str) -> Result<(String, String), ConnectError> {
    if let Some(impersonation) = app.state::<WatchManager>().impersonation(context) {
        return Err(ConnectError::Failed {
            message: format!(
                "The Argo CD API cannot act as {}: stop the impersonation to use it.",
                impersonation.user
            ),
        });
    }
    let settings =
        load_config(app, CLUSTERS_FILE).map_err(|message| ConnectError::Failed { message })?;
    let url = settings[context]["argocd"]["url"]
        .as_str()
        .filter(|url| !url.is_empty())
        .ok_or_else(|| ConnectError::Failed {
            message: "Set the Argo CD API URL in Settings > Clusters.".into(),
        })?;
    let token = match keychain(context)?.get_password() {
        Err(keyring::Error::NoEntry) => {
            return Err(ConnectError::Failed {
                message: "No Argo CD token is saved in the OS keychain for this cluster.".into(),
            });
        }
        read => read?,
    };
    Ok((url.to_owned(), token))
}

#[tauri::command]
pub async fn argocd_diff(
    app: tauri::AppHandle,
    context: String,
    namespace: String,
    name: String,
) -> Result<Vec<Difference>, ConnectError> {
    let (url, token) = connection(&app, &context)?;
    argocd::diff(&argocd::server(&url, token)?, &namespace, &name).await
}

#[tauri::command]
pub async fn argocd_history(
    app: tauri::AppHandle,
    context: String,
    namespace: String,
    name: String,
) -> Result<Vec<serde_json::Value>, ConnectError> {
    let (url, token) = connection(&app, &context)?;
    argocd::history(&argocd::server(&url, token)?, &namespace, &name).await
}

/// Rolls the Application back to the history entry `id`, after the webview confirmed it. Refused in read-only mode.
#[tauri::command]
pub async fn argocd_rollback(
    app: tauri::AppHandle,
    context: String,
    namespace: String,
    name: String,
    id: i64,
) -> Result<(), ConnectError> {
    refuse_read_only(&app, &context)?;
    let (url, token) = connection(&app, &context)?;
    argocd::rollback(&argocd::server(&url, token)?, &namespace, &name, id).await
}

/// The Argo CD account the saved token belongs to, at the saved URL, for the Test button of Settings > Clusters.
#[tauri::command]
pub async fn argocd_test(app: tauri::AppHandle, context: String) -> Result<String, ConnectError> {
    let (url, token) = connection(&app, &context)?;
    argocd::account(&argocd::server(&url, token)?).await
}

/// Whether the OS keychain holds an Argo CD token for `context`, for the summary of Settings > Clusters.
#[tauri::command(async)]
pub fn argocd_token_saved(context: String) -> Result<bool, ConnectError> {
    match keychain(&context)?.get_password() {
        Err(keyring::Error::NoEntry) => Ok(false),
        read => Ok(read.map(|_| true)?),
    }
}

/// Keeps the Argo CD token of `context` in the OS keychain; an empty one removes it.
#[tauri::command(async)]
pub fn save_argocd_token(context: String, token: String) -> Result<(), ConnectError> {
    promql::store(keychain(&context)?, &token)
}
