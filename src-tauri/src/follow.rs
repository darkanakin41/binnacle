//! Open details that follow their object: the webview hears that it changed or was deleted, and reads it again itself.
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};

use binnacle_kube::{ObjectChange, WatchManager};
use tauri::async_runtime::JoinHandle;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub struct FollowedObjects {
    tasks: Mutex<HashMap<u32, JoinHandle<()>>>,
    next_id: AtomicU32,
}

/// Sends `changes` each change of the object `name` of a context, until `unwatch_resource` or an `unwatched` one.
/// `namespace` is empty for a cluster-scoped kind.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn watch_resource(
    app: AppHandle,
    followed: State<FollowedObjects>,
    context: String,
    group: String,
    kind: String,
    namespace: String,
    name: String,
    changes: Channel<ObjectChange>,
) -> u32 {
    let id = followed.next_id.fetch_add(1, Ordering::Relaxed);
    let task = tauri::async_runtime::spawn(async move {
        let watches = app.state::<WatchManager>();
        // A failed send means the webview is gone.
        let tell = |change| {
            let _ = changes.send(change);
        };
        match crate::served(&watches, &context, &group, &kind).await {
            Ok(kind) => {
                watches
                    .follow_object(&context, &kind, &namespace, &name, tell)
                    .await
            }
            Err(_) => tell(ObjectChange::Unwatched),
        }
    });
    followed.tasks.lock().unwrap().insert(id, task);
    id
}

#[tauri::command]
pub fn unwatch_resource(followed: State<FollowedObjects>, watch: u32) {
    if let Some(task) = followed.tasks.lock().unwrap().remove(&watch) {
        task.abort();
    }
}
