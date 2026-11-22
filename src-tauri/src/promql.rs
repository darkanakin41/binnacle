//! The PromQL source of each cluster, which Settings > Clusters saves in `clusters.json`; the token or password of a
//! URL source stays in the OS keychain.
use binnacle_kube::packs::{self, Probe, Variables};
use binnacle_kube::promql::{Answer, Auth, Detection, Source};
use binnacle_kube::{ConnectError, WatchManager};
use tauri::State;

fn keychain(context: &str) -> Result<keyring::Entry, ConnectError> {
    Ok(keyring::Entry::new(
        "binnacle",
        &format!("metrics/{context}"),
    )?)
}

#[tauri::command]
pub async fn detect_metrics(
    watches: State<'_, WatchManager>,
    context: String,
) -> Result<Detection, ConnectError> {
    let client = watches.client(&context).await?;
    binnacle_kube::promql::detect(&client).await
}

/// The token or password of the URL source of `context`, for a source that needs one.
fn secret(context: &str, source: &Source) -> Result<Option<String>, ConnectError> {
    Ok(match source {
        Source::Url { auth, .. } if *auth != Auth::None => {
            match keychain(context)?.get_password() {
                Err(keyring::Error::NoEntry) => None,
                read => Some(read?),
            }
        }
        _ => None,
    })
}

/// Runs `query` against `source`, its variables replaced, with the secret of the context from the keychain.
#[tauri::command]
pub async fn test_metrics_query(
    watches: State<'_, WatchManager>,
    context: String,
    source: Source,
    query: String,
    variables: Variables,
) -> Result<Answer, ConnectError> {
    let query = packs::expand(&query, &variables)?;
    let secret = secret(&context, &source)?;
    let client = watches.client(&context).await?;
    binnacle_kube::promql::query(&client, &source, secret, &query).await
}

/// The query packs, the one whose metric names `source` has first.
#[tauri::command]
pub async fn probe_metrics_packs(
    watches: State<'_, WatchManager>,
    context: String,
    source: Source,
) -> Result<Vec<Probe>, ConnectError> {
    let secret = secret(&context, &source)?;
    let client = watches.client(&context).await?;
    packs::probe(&client, &source, secret).await
}

/// Keeps the token or password of the URL source of `context` in the OS keychain; an empty one removes it.
#[tauri::command]
pub fn save_metrics_secret(context: String, secret: String) -> Result<(), ConnectError> {
    let entry = keychain(&context)?;
    match secret.as_str() {
        "" => match entry.delete_credential() {
            Err(keyring::Error::NoEntry) => Ok(()),
            deleted => Ok(deleted?),
        },
        secret => Ok(entry.set_password(secret)?),
    }
}
