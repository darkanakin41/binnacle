//! Downloads of a file from a pod to a place the user picks.
use std::collections::HashMap;
use std::sync::Mutex;

use binnacle_kube::files::{self, Downloaded};
use binnacle_kube::{ConnectError, WatchManager};
use futures::future::{AbortHandle, abortable};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

/// The downloads under way, by the id the webview gave each.
#[derive(Default)]
pub struct Downloads(Mutex<HashMap<u32, AbortHandle>>);

/// The bytes that came, of all of them.
#[derive(Clone, serde::Serialize)]
pub struct Progress {
    received: u64,
    size: u64,
}

/// Asks where to save the file at `path` of `container`, and saves it there; None when the user cancels the dialog, or
/// the download with `cancel_download`. It only reads, so read-only mode keeps it.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn download_file(
    app: AppHandle,
    watches: State<'_, WatchManager>,
    downloads: State<'_, Downloads>,
    id: u32,
    context: String,
    namespace: String,
    pod: String,
    container: String,
    path: String,
    progress: Channel<Progress>,
) -> Result<Option<Downloaded>, ConnectError> {
    files::check(&path)?;
    // Covers the dialog and the connection too, so a cancel while they are open is not lost.
    let (download, abort) = abortable(async {
        // From what the user typed: the pod has no say in the name.
        let name = path.rsplit('/').next().unwrap_or_default();
        let Some(picked) = app
            .dialog()
            .file()
            .set_title("Download file")
            .set_file_name(name)
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let local = picked.into_path()?;
        let client = watches.client(&context).await?;
        let tell = |received, size| {
            // A failed send means the webview is gone.
            let _ = progress.send(Progress { received, size });
        };
        files::download(&client, &namespace, &pod, &container, &path, &local, tell)
            .await
            .map(Some)
    });
    downloads.0.lock().unwrap().insert(id, abort);
    let downloaded = download.await;
    downloads.0.lock().unwrap().remove(&id);
    downloaded.unwrap_or(Ok(None))
}

/// Stops a download, which leaves nothing on the disk.
#[tauri::command]
pub fn cancel_download(downloads: State<'_, Downloads>, id: u32) {
    if let Some(abort) = downloads.0.lock().unwrap().remove(&id) {
        abort.abort();
    }
}
