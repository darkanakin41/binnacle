//! The Helm releases of a context, through the `helm` binary set in Settings > Clusters > Helm, and the chart
//! repositories the cluster uses or the user added, which the app reads itself.
use binnacle_kube::charts::{self, Added, Chart, Credentials, Files, Repository, Version};
use binnacle_kube::helm::{Helm, Release, Revision};
use binnacle_kube::{ConnectError, WatchManager};
use tauri::{Manager, State};

/// The repositories the user added by hand, for all clusters, next to `kubeconfigs.json`.
const REPOSITORIES_FILE: &str = "helmrepositories.json";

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

fn failed(message: String) -> ConnectError {
    ConnectError::Failed { message }
}

/// The repositories the objects of `context` deploy from, with the ones added by hand.
#[tauri::command]
pub async fn helm_repositories(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
) -> Result<Vec<Repository>, ConnectError> {
    let added: Vec<Added> = crate::read_json(&app, REPOSITORIES_FILE).map_err(failed)?;
    charts::repositories(&watches.client(&context).await?, &added).await
}

#[tauri::command]
pub fn add_helm_repository(
    app: tauri::AppHandle,
    name: String,
    url: String,
) -> Result<(), ConnectError> {
    let url = charts::check_url(&url)?;
    let name = name.trim();
    if name.is_empty() {
        return Err(failed("Name the repository.".into()));
    }
    let mut added: Vec<Added> = crate::read_json(&app, REPOSITORIES_FILE).map_err(failed)?;
    if added
        .iter()
        .any(|one| charts::normalize(&one.url) == charts::normalize(&url))
    {
        return Err(failed(format!("{url} is already added.")));
    }
    added.push(Added {
        name: name.into(),
        url,
    });
    crate::write_json(&app, REPOSITORIES_FILE, &added).map_err(failed)
}

/// Removes a repository added by hand; one the cluster uses stays listed.
#[tauri::command]
pub fn remove_helm_repository(app: tauri::AppHandle, url: String) -> Result<(), ConnectError> {
    let mut added: Vec<Added> = crate::read_json(&app, REPOSITORIES_FILE).map_err(failed)?;
    added.retain(|one| charts::normalize(&one.url) != charts::normalize(&url));
    crate::write_json(&app, REPOSITORIES_FILE, &added).map_err(failed)
}

fn keychain(url: &str) -> Result<keyring::Entry, ConnectError> {
    Ok(keyring::Entry::new(
        "binnacle",
        &format!("helm-repository/{}", charts::normalize(url)),
    )?)
}

/// The credentials of the repository at `url`, from the OS keychain; they never reach the webview.
fn credentials(url: &str) -> Result<Option<Credentials>, ConnectError> {
    match keychain(url)?.get_password() {
        Err(keyring::Error::NoEntry) => Ok(None),
        read => Ok(serde_json::from_str(&read?).ok()),
    }
}

#[tauri::command]
pub async fn helm_repository_charts(url: String) -> Result<Vec<Chart>, ConnectError> {
    charts::charts(&url, credentials(&url)?.as_ref()).await
}

#[tauri::command]
pub async fn helm_chart_versions(url: String, chart: String) -> Result<Vec<Version>, ConnectError> {
    charts::versions(&url, &chart, credentials(&url)?.as_ref()).await
}

#[tauri::command]
pub async fn helm_chart_files(
    url: String,
    chart: String,
    version: String,
) -> Result<Files, ConnectError> {
    charts::files(&url, &chart, &version, credentials(&url)?.as_ref()).await
}

/// The username saved for the repository at `url`, or none; the password stays in the keychain.
#[tauri::command(async)]
pub fn helm_repository_username(url: String) -> Result<Option<String>, ConnectError> {
    Ok(credentials(&url)?.map(|saved| saved.username))
}

/// Keeps the credentials of the repository at `url` in the OS keychain; an empty password removes them.
#[tauri::command(async)]
pub fn save_helm_repository_credentials(
    url: String,
    username: String,
    password: String,
) -> Result<(), ConnectError> {
    let secret = if password.is_empty() {
        String::new()
    } else {
        serde_json::to_string(&Credentials {
            username: username.trim().into(),
            password,
        })?
    };
    crate::promql::store(keychain(&url)?, &secret)
}

/// Upgrades a release to `chart` at `version` of the repository at `url`, after the webview confirmed it. The app
/// downloads the archive itself, so helm gets a file and never the credentials. Refused in read-only mode.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn helm_upgrade_from_repository(
    app: tauri::AppHandle,
    context: String,
    namespace: String,
    name: String,
    url: String,
    chart: String,
    version: String,
    values: String,
) -> Result<(), ConnectError> {
    crate::refuse_read_only(&app, &context)?;
    let helm = helm(&app, &context)?;
    let archive = charts::archive(&url, &chart, &version, credentials(&url)?.as_ref()).await?;
    let file = ChartFile::write(&archive)?;
    let path = file.0.to_string_lossy().into_owned();
    helm.upgrade(&namespace, &name, &path, "", &values).await
}

/// A chart archive in the temporary directory, readable by this user only, removed when dropped.
struct ChartFile(std::path::PathBuf);

impl ChartFile {
    fn write(archive: &[u8]) -> Result<Self, ConnectError> {
        use std::io::Write;
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("binnacle-chart-{}-{nanos}.tgz", std::process::id()));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let file = Self(path);
        options.open(&file.0)?.write_all(archive)?;
        Ok(file)
    }
}

impl Drop for ChartFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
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

    #[test]
    fn a_chart_file_is_private_and_removed_after_use() {
        let file = super::ChartFile::write(b"archive").unwrap();
        let path = file.0.clone();
        assert_eq!(std::fs::read(&path).unwrap(), b"archive");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        drop(file);
        assert!(!path.exists());
    }
}
