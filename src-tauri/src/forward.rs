//! Port-forwards of every context, which run until stopped or the app quits. Allowed in read-only mode: a forward
//! changes nothing on the cluster, and RBAC still needs create on pods/portforward.
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::SystemTime;

use binnacle_kube::forward::{Forward, Target};
use binnacle_kube::{ConnectError, WatchManager};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

/// A forward as Settings > Clusters saves it under `forwards`, to restore on launch.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    #[serde(flatten)]
    target: Target,
    local_port: u16,
}

struct Entry {
    id: u32,
    context: String,
    saved: Saved,
    /// Err when a saved forward failed to start on launch: it stays listed with why.
    forward: Result<Forward, String>,
    started: SystemTime,
}

#[derive(Default)]
pub struct Forwards {
    /// Dropping an entry closes its forward.
    entries: Mutex<Vec<Entry>>,
    next_id: AtomicU32,
}

impl Forwards {
    fn add(&self, context: String, saved: Saved, forward: Result<Forward, String>) -> u32 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        self.entries.lock().unwrap().push(Entry {
            id,
            context,
            saved,
            forward,
            started: SystemTime::now(),
        });
        id
    }
}

async fn start(app: &AppHandle, context: &str, saved: &Saved) -> Result<Forward, ConnectError> {
    let client = app.state::<WatchManager>().client(context).await?;
    Forward::start(&client, saved.target.clone(), saved.local_port).await
}

/// Starts a forward on 127.0.0.1:`local_port` and returns it as `list_forwards` lists it; a local port of 0 lets the
/// system pick one.
#[tauri::command]
pub async fn start_forward(
    app: AppHandle,
    forwards: State<'_, Forwards>,
    context: String,
    forward: Saved,
) -> Result<serde_json::Value, ConnectError> {
    let started = start(&app, &context, &forward).await?;
    let saved = Saved {
        local_port: started.local_port,
        ..forward
    };
    let id = forwards.add(context.clone(), saved.clone(), Ok(started));
    Ok(listed(
        id,
        &context,
        &saved,
        &Ok(Default::default()),
        SystemTime::now(),
    ))
}

fn listed(
    id: u32,
    context: &str,
    saved: &Saved,
    status: &Result<binnacle_kube::forward::Status, String>,
    started: SystemTime,
) -> serde_json::Value {
    let mut value = serde_json::to_value(saved).expect("a forward serialises");
    value["id"] = id.into();
    value["context"] = context.into();
    match status {
        Ok(status) => {
            value["pod"] = status.pod.clone().into();
            value["error"] = status.error.clone().into();
            value["startedAt"] = started
                .duration_since(SystemTime::UNIX_EPOCH)
                .map_or(0, |since| since.as_millis() as u64)
                .into();
        }
        Err(failed) => value["failed"] = failed.clone().into(),
    }
    value
}

/// Every forward with the pod its last connection went through, why the last one failed, if it did, and `startedAt` in
/// ms since the epoch; `failed` says why a saved forward did not start on launch.
#[tauri::command]
pub fn list_forwards(forwards: State<Forwards>) -> Vec<serde_json::Value> {
    forwards
        .entries
        .lock()
        .unwrap()
        .iter()
        .map(|entry| {
            let status = entry
                .forward
                .as_ref()
                .map(Forward::status)
                .map_err(Clone::clone);
            listed(
                entry.id,
                &entry.context,
                &entry.saved,
                &status,
                entry.started,
            )
        })
        .collect()
}

/// Closes the forward and every connection through it.
#[tauri::command]
pub fn stop_forward(forwards: State<Forwards>, id: u32) {
    forwards
        .entries
        .lock()
        .unwrap()
        .retain(|entry| entry.id != id);
}

/// A free local port for a forward to `remote`.
#[tauri::command]
pub fn suggest_port(remote: u16) -> u16 {
    binnacle_kube::forward::suggest_port(remote)
}

fn message(error: ConnectError) -> String {
    match error {
        ConnectError::Login { message }
        | ConnectError::Failed { message }
        | ConnectError::Conflict { message }
        | ConnectError::FieldConflict { message, .. } => message,
    }
}

/// Starts the forwards of `context` again on their ports, so their connections act as the identity it has now.
pub async fn restart(app: &AppHandle, context: &str) {
    let forwards = app.state::<Forwards>();
    let stopped: Vec<Entry> = {
        let mut entries = forwards.entries.lock().unwrap();
        let (stopped, kept) = entries
            .drain(..)
            .partition(|entry| entry.context == context);
        *entries = kept;
        stopped
    };
    for entry in stopped {
        if let Ok(forward) = entry.forward {
            forward.stop().await;
        }
        let forward = start(app, context, &entry.saved).await.map_err(message);
        forwards.entries.lock().unwrap().push(Entry {
            forward,
            started: SystemTime::now(),
            ..entry
        });
    }
}

/// Starts the forwards `clusters.json` saves, as the webview saved them under `<context>.forwards`.
pub fn restore(app: &AppHandle, clusters: serde_json::Value) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let serde_json::Value::Object(contexts) = clusters else {
            return;
        };
        for (context, settings) in contexts {
            let saved: Vec<Saved> =
                serde_json::from_value(settings["forwards"].clone()).unwrap_or_default();
            for saved in saved {
                let forward = start(&app, &context, &saved).await.map_err(message);
                app.state::<Forwards>().add(context.clone(), saved, forward);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_the_forwards_the_webview_saves() {
        let saved: Vec<super::Saved> = serde_json::from_value(serde_json::json!([
            { "namespace": "apps", "kind": "Service", "name": "web", "port": 80, "localPort": 8080 },
        ]))
        .unwrap();
        assert_eq!(saved[0].local_port, 8080);
        assert_eq!(saved[0].target.port, 80);
    }
}
