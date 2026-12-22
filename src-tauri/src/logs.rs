//! Log views whose lines live in Rust: the webview asks for a window of lines, and a following view gets the last
//! lines again in 100 ms batches.
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use binnacle_kube::logs::{LogMatch, LogOptions, LogPod, LogQuery, LogStreams, Order};
use binnacle_kube::{ConnectError, WatchManager};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

const BATCH: Duration = Duration::from_millis(100);

/// The window a view shows: from `row`, or the last lines while it follows.
#[derive(Default)]
struct Query {
    row: Option<usize>,
    limit: usize,
    query: LogQuery,
}

struct View {
    /// Dropping it stops the streams.
    streams: LogStreams,
    query: Query,
    flushed_rev: u64,
    /// Serialized `LogWindow`s; without lines when the view does not follow, unless the webview asked for them.
    updates: Channel<InvokeResponseBody>,
}

#[derive(Default)]
pub struct LogViews {
    views: Mutex<HashMap<u32, View>>,
    next_id: AtomicU32,
}

impl LogViews {
    /// Sends the window on the view's channel rather than as the command's reply: the webview gets the channel's
    /// messages in order, while a reply could arrive before an update sent earlier, whose lines would then stay.
    fn window(
        &self,
        view: u32,
        row: Option<usize>,
        limit: usize,
        query: LogQuery,
    ) -> Result<(), String> {
        let mut views = self.views.lock().unwrap();
        let view = views.get_mut(&view).ok_or("no such log view")?;
        let mut store = view.streams.store.lock().unwrap();
        view.flushed_rev = store.rev();
        let json =
            serde_json::to_string(&store.window(row, limit, &query)).map_err(|e| e.to_string())?;
        drop(store);
        view.query = Query { row, limit, query };
        view.updates.send(json.into()).map_err(|e| e.to_string())
    }

    fn flush(&self) {
        for view in self.views.lock().unwrap().values_mut() {
            let mut store = view.streams.store.lock().unwrap();
            if store.rev() == view.flushed_rev {
                continue;
            }
            view.flushed_rev = store.rev();
            let Query { row, limit, query } = &view.query;
            let json = match row {
                None => serde_json::to_string(&store.window(None, *limit, query)),
                // A view the user scrolled keeps its lines; it learns how many there are now.
                Some(_) => {
                    let window = store.window(Some(0), 0, query);
                    serde_json::to_string(&serde_json::json!({
                        "total": window.total,
                        "rows": window.rows,
                        "width": window.width,
                        "matches": window.matches,
                        "received": window.received,
                        "streams": window.streams,
                    }))
                }
            };
            // A failed send means the webview is gone; close_logs drops the view.
            let _ = view.updates.send(json.expect("a window serializes").into());
        }
    }
}

pub fn flush_every_batch(app: AppHandle) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(BATCH);
            app.state::<LogViews>().flush();
        }
    });
}

/// The pods of `namespace` that the label `selector` matches, in `order`, for the stream picker.
#[tauri::command]
pub async fn log_pods(
    watches: State<'_, WatchManager>,
    context: String,
    namespace: String,
    selector: String,
    order: Order,
) -> Result<Vec<LogPod>, ConnectError> {
    let client = watches.client(&context).await?;
    binnacle_kube::logs::pods(&client, &namespace, &selector, order).await
}

/// Follows the logs of the first `options.maxStreams` of `pods` (5 by default, 20 at most). Changes go to `updates`.
#[tauri::command]
pub async fn open_logs(
    app: AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    namespace: String,
    pods: Vec<String>,
    options: LogOptions,
    updates: Channel<InvokeResponseBody>,
) -> Result<u32, ConnectError> {
    let client = watches.client(&context).await?;
    let streams = LogStreams::open(&client, &namespace, &pods, &options);
    let views = app.state::<LogViews>();
    let id = views.next_id.fetch_add(1, Ordering::Relaxed);
    views.views.lock().unwrap().insert(
        id,
        View {
            streams,
            query: Query::default(),
            flushed_rev: 0,
            updates,
        },
    );
    Ok(id)
}

/// Sends on the view's channel the lines `query` picks, from the one that holds `row`, or the last ones when `row` is
/// null, which makes the view follow: later updates send the last lines again.
#[tauri::command]
pub fn log_window(
    views: State<LogViews>,
    view: u32,
    row: Option<usize>,
    limit: usize,
    query: LogQuery,
) -> Result<(), String> {
    views.window(view, row, limit, query)
}

/// The `nth` line that contains `query.search`, counted back from the last when negative and around past either end.
#[tauri::command]
pub fn log_match(
    views: State<LogViews>,
    view: u32,
    query: LogQuery,
    nth: i64,
) -> Result<Option<LogMatch>, String> {
    let views = views.views.lock().unwrap();
    let view = views.get(&view).ok_or("no such log view")?;
    Ok(view.streams.store.lock().unwrap().find(&query, nth))
}

/// Asks where to save the lines of a view that `query` picks, and writes them; false when the user cancels.
#[tauri::command]
pub async fn save_logs(
    app: AppHandle,
    view: u32,
    query: LogQuery,
    name: String,
) -> Result<bool, String> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Download logs")
        .set_file_name(format!("{name}.log"))
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    let text = {
        let views = app.state::<LogViews>();
        let views = views.views.lock().unwrap();
        let view = views.get(&view).ok_or("no such log view")?;
        view.streams.store.lock().unwrap().text(&query)
    };
    std::fs::write(path, text).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Stops the streams of a view.
#[tauri::command]
pub fn close_logs(views: State<LogViews>, view: u32) {
    views.views.lock().unwrap().remove(&view);
}

#[cfg(test)]
mod tests {
    use super::*;
    use binnacle_kube::logs::Level;
    use binnacle_kube::{ConnectionOverride, Kubeconfig};
    use std::io::{Read, Write};
    use std::sync::Arc;

    /// A view on a fake API server whose pod logs one plain and one error line.
    fn view(views: &LogViews, sent: Arc<Mutex<Vec<String>>>) -> u32 {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let _ = stream.read(&mut [0; 4096]);
                let body =
                    "2026-01-01T00:00:01Z started\n2026-01-01T00:00:02Z level=error failed\n";
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        let kubeconfig = Kubeconfig::from_yaml(&format!(
            "clusters: [{{name: c, cluster: {{server: 'http://127.0.0.1:{port}'}}}}]\n\
             users: [{{name: u, user: {{}}}}]\n\
             contexts: [{{name: k, context: {{cluster: c, user: u}}}}]\n"
        ))
        .unwrap();
        let streams = tauri::async_runtime::block_on(async {
            let client = binnacle_kube::client(&kubeconfig, "k", &ConnectionOverride::default())
                .await
                .unwrap();
            LogStreams::open(&client, "a", &["p".into()], &LogOptions::default())
        });
        let updates = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                sent.lock().unwrap().push(json);
            }
            Ok(())
        });
        let query = Query {
            limit: 10,
            ..Query::default()
        };
        let all = LogQuery::default();
        for _ in 0..100 {
            if streams.store.lock().unwrap().window(None, 10, &all).total == 2 {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        views.views.lock().unwrap().insert(
            0,
            View {
                streams,
                query,
                flushed_rev: 0,
                updates,
            },
        );
        0
    }

    #[test]
    fn sends_an_asked_window_on_the_channel_after_the_updates_before_it() {
        let sent = Arc::new(Mutex::new(Vec::new()));
        let views = LogViews::default();
        let id = view(&views, sent.clone());
        views.flush();
        let errors = LogQuery {
            level: Level::Error,
            ..LogQuery::default()
        };
        views.window(id, None, 10, errors).unwrap();

        let sent: Vec<serde_json::Value> = sent
            .lock()
            .unwrap()
            .iter()
            .map(|json| serde_json::from_str(json).unwrap())
            .collect();
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[0]["lines"].as_array().unwrap().len(), 2);
        assert_eq!(sent[1]["lines"].as_array().unwrap().len(), 1);
        assert_eq!(sent[1]["lines"][0]["text"], "level=error failed");
        assert!(views.window(id + 1, None, 10, LogQuery::default()).is_err());
    }
}
