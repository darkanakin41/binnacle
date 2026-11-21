//! Shell views: the terminal output goes to the webview as raw bytes, and the keys come back.
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};

use binnacle_kube::shell::{ShellEvent, ShellSession};
use binnacle_kube::{ConnectError, WatchManager};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub struct ShellViews {
    /// Dropping a session closes it.
    sessions: Mutex<HashMap<u32, ShellSession>>,
    next_id: AtomicU32,
}

/// Opens a shell in `container` of `pod`. Its output goes to `output` as bytes, and its end as `{ "ended": message }`,
/// where message is null after a clean exit. Refused on a context in read-only mode: a shell can change anything.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn open_shell(
    app: AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    namespace: String,
    pod: String,
    container: Option<String>,
    columns: u16,
    rows: u16,
    output: Channel<InvokeResponseBody>,
) -> Result<u32, ConnectError> {
    crate::refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    let session = ShellSession::open(
        &client,
        &namespace,
        &pod,
        container.as_deref(),
        (columns, rows),
        move |event| {
            let body = match event {
                ShellEvent::Output(bytes) => InvokeResponseBody::Raw(bytes),
                ShellEvent::Ended { message } => {
                    serde_json::json!({ "ended": message }).to_string().into()
                }
            };
            // A failed send means the webview is gone; close_shell drops the session.
            let _ = output.send(body);
        },
    )
    .await?;
    let views = app.state::<ShellViews>();
    let id = views.next_id.fetch_add(1, Ordering::Relaxed);
    views.sessions.lock().unwrap().insert(id, session);
    Ok(id)
}

#[tauri::command]
pub fn shell_input(views: State<ShellViews>, session: u32, keys: String) {
    if let Some(session) = views.sessions.lock().unwrap().get(&session) {
        session.write(keys.into_bytes());
    }
}

#[tauri::command]
pub fn resize_shell(views: State<ShellViews>, session: u32, columns: u16, rows: u16) {
    if let Some(session) = views.sessions.lock().unwrap().get(&session) {
        session.resize(columns, rows);
    }
}

/// Closes the session, which hangs up the shell in the container.
#[tauri::command]
pub fn close_shell(views: State<ShellViews>, session: u32) {
    views.sessions.lock().unwrap().remove(&session);
}
