//! The PromQL source of each cluster, which Settings > Clusters saves in `clusters.json`; the token or password of a
//! URL source stays in the OS keychain.
use std::collections::HashMap;
use std::sync::Mutex;

use binnacle_kube::packs::{self, Probe, Variables};
use binnacle_kube::promql::{Answer, Auth, Detection, Series, Source, Span};
use binnacle_kube::{ConnectError, WatchManager};
use futures::future::{AbortHandle, abortable};
use tauri::State;

/// The range queries in flight, by the id the webview gave each, so a closed view cancels its queries.
#[derive(Default)]
pub struct RangeQueries(Mutex<HashMap<u32, AbortHandle>>);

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

/// Runs the range query `query` over `span`, its variables replaced, until it answers or `cancel_metrics_range` stops it.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn metrics_range(
    watches: State<'_, WatchManager>,
    queries: State<'_, RangeQueries>,
    id: u32,
    context: String,
    source: Source,
    query: String,
    variables: Variables,
    span: Span,
) -> Result<Vec<Series>, ConnectError> {
    let query = packs::expand(&query, &variables)?;
    let secret = secret(&context, &source)?;
    let client = watches.client(&context).await?;
    let (range, abort) = abortable(binnacle_kube::promql::range(
        &client, &source, secret, &query, span,
    ));
    queries.0.lock().unwrap().insert(id, abort);
    let answered = range.await;
    queries.0.lock().unwrap().remove(&id);
    answered.unwrap_or_else(|_| {
        Err(ConnectError::Failed {
            message: "The query was cancelled.".into(),
        })
    })
}

#[tauri::command]
pub fn cancel_metrics_range(queries: State<'_, RangeQueries>, id: u32) {
    if let Some(abort) = queries.0.lock().unwrap().remove(&id) {
        abort.abort();
    }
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
#[tauri::command(async)]
pub fn save_metrics_secret(context: String, secret: String) -> Result<(), ConnectError> {
    store(keychain(&context)?, &secret)
}

/// Keeps `secret` in the keychain `entry`; an empty one removes it. The commands that use a keychain are async: it may
/// ask the user to unlock it, which would freeze the window from the main thread.
pub(crate) fn store(entry: keyring::Entry, secret: &str) -> Result<(), ConnectError> {
    match secret {
        "" => match entry.delete_credential() {
            Err(keyring::Error::NoEntry) => Ok(()),
            deleted => Ok(deleted?),
        },
        secret => Ok(entry.set_password(secret)?),
    }
}
