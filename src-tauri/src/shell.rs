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
    sessions: Mutex<HashMap<u32, Open<ShellSession>>>,
    next_id: AtomicU32,
}

struct Open<S> {
    context: String,
    output: Channel<InvokeResponseBody>,
    /// Dropping it closes the shell.
    session: S,
}

fn ended(message: Option<String>) -> InvokeResponseBody {
    serde_json::json!({ "ended": message }).to_string().into()
}

/// Closes the open shells of each context that `clusters.json`, as just saved, sets to read-only mode.
pub fn close_read_only(views: &ShellViews, clusters: &serde_json::Value) {
    close_where_read_only(&mut views.sessions.lock().unwrap(), clusters);
}

fn close_where_read_only<S>(sessions: &mut HashMap<u32, Open<S>>, clusters: &serde_json::Value) {
    sessions.retain(|_, open| {
        let keep = !crate::read_only(clusters, &open.context);
        if !keep {
            let message = format!("{} was set to read-only mode", open.context);
            let _ = open.output.send(ended(Some(message)));
        }
        keep
    });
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
    let events = output.clone();
    let session = ShellSession::open(
        &client,
        &namespace,
        &pod,
        container.as_deref(),
        (columns, rows),
        move |event| {
            let body = match event {
                ShellEvent::Output(bytes) => InvokeResponseBody::Raw(bytes),
                ShellEvent::Ended { message } => ended(message),
            };
            // A failed send means the webview is gone; close_shell drops the session.
            let _ = events.send(body);
        },
    )
    .await?;
    let views = app.state::<ShellViews>();
    let id = views.next_id.fetch_add(1, Ordering::Relaxed);
    let open = Open {
        context: context.clone(),
        output,
        session,
    };
    views.sessions.lock().unwrap().insert(id, open);
    // Read-only mode may have been turned on while the shell opened, before `close_read_only` could see it.
    crate::refuse_read_only(&app, &context)
        .inspect_err(|_| drop(views.sessions.lock().unwrap().remove(&id)))?;
    Ok(id)
}

/// Adds a debug container of `image` beside the container `target` of `pod`, after the webview confirmed it, and
/// returns its name once it runs, for `open_shell`. Refused in read-only mode.
#[tauri::command]
pub async fn start_debug(
    app: AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    namespace: String,
    pod: String,
    target: String,
    image: String,
) -> Result<String, ConnectError> {
    crate::refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    binnacle_kube::debug::start(&client, &namespace, &pod, &target, &image).await
}

#[tauri::command]
pub fn shell_input(views: State<ShellViews>, session: u32, keys: String) {
    if let Some(open) = views.sessions.lock().unwrap().get(&session) {
        open.session.write(keys.into_bytes());
    }
}

/// Tells the session that its terminal drew `bytes` more of the output, so a shell that waited goes on.
#[tauri::command]
pub fn shell_drawn(views: State<ShellViews>, session: u32, bytes: usize) {
    if let Some(open) = views.sessions.lock().unwrap().get(&session) {
        open.session.drawn(bytes);
    }
}

#[tauri::command]
pub fn resize_shell(views: State<ShellViews>, session: u32, columns: u16, rows: u16) {
    if let Some(open) = views.sessions.lock().unwrap().get(&session) {
        open.session.resize(columns, rows);
    }
}

/// Closes the session, which hangs up the shell in the container.
#[tauri::command]
pub fn close_shell(views: State<ShellViews>, session: u32) {
    views.sessions.lock().unwrap().remove(&session);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn turning_read_only_on_closes_the_shells_of_that_context() {
        let told = Arc::new(Mutex::new(Vec::new()));
        let open = |id: u32, context: &str| {
            let told = told.clone();
            let output = Channel::new(move |body| {
                let InvokeResponseBody::Json(json) = body else {
                    panic!("the end of a shell is JSON");
                };
                told.lock().unwrap().push((id, json));
                Ok(())
            });
            let context = context.to_owned();
            let session = ();
            (
                id,
                Open {
                    context,
                    output,
                    session,
                },
            )
        };
        let mut sessions = HashMap::from([open(1, "prod"), open(2, "lab")]);
        close_where_read_only(
            &mut sessions,
            &serde_json::json!({ "prod": { "safety": { "readOnly": true } } }),
        );
        assert_eq!(sessions.into_keys().collect::<Vec<_>>(), [2]);
        assert_eq!(
            *told.lock().unwrap(),
            [(
                1,
                r#"{"ended":"prod was set to read-only mode"}"#.to_owned()
            )]
        );
    }
}
