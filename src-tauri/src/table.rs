//! List views whose rows live in Rust: the webview asks for a window and gets later changes in 100 ms batches.
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use binnacle_kube::list_metrics;
use binnacle_kube::provenance::Rule;
use binnacle_kube::store::{Filter, Grouping, Sent, Sort, TableStore};
use binnacle_kube::{ConnectError, Update, WatchManager};
use tauri::async_runtime::JoinHandle;
use tauri::ipc::{Channel, InvokeResponseBody, Response};
use tauri::{AppHandle, Manager, State};

/// Changes to a view reach the webview at most this often, several changes to one row as one.
const BATCH: Duration = Duration::from_millis(100);

struct View {
    store: TableStore,
    sent: Sent,
    flushed_rev: u64,
    /// Serialized `Window`s, written straight from the borrowed rows, or `{"error": ConnectError}`.
    updates: Channel<InvokeResponseBody>,
    /// Feed the store from the watch, and the metrics for pods and nodes; closing the view stops them, which leaves
    /// the watch.
    feeds: Vec<JoinHandle<()>>,
}

#[derive(Default)]
pub struct TableViews {
    views: Mutex<HashMap<u32, View>>,
    next_id: AtomicU32,
}

impl TableViews {
    /// Changes the rows of a view, e.g. with the events of its watch. Returns false once the view is closed.
    pub fn with_store(&self, view: u32, change: impl FnOnce(&mut TableStore)) -> bool {
        let mut views = self.views.lock().unwrap();
        views
            .get_mut(&view)
            .map(|view| change(&mut view.store))
            .is_some()
    }

    /// Applies an update of the view's watch, and sends an outage, its end or an error to the webview. Returns false
    /// once the view is closed.
    fn apply(&self, view: u32, update: Update) -> bool {
        let mut views = self.views.lock().unwrap();
        let Some(view) = views.get_mut(&view) else {
            return false;
        };
        let notice = match &update {
            Update::Failed(outage) => Some(serde_json::json!({ "outage": outage })),
            Update::Live => Some(serde_json::json!({ "live": true })),
            _ => None,
        };
        if let Err(error) = view.store.apply_update(update) {
            let _ = view
                .updates
                .send(serde_json::json!({ "error": error }).to_string().into());
        }
        if let Some(notice) = notice {
            let _ = view.updates.send(notice.to_string().into());
        }
        true
    }

    fn open(&self, kind: &str, rules: Vec<Rule>, updates: Channel<InvokeResponseBody>) -> u32 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let view = View {
            store: TableStore::new(kind, rules),
            sent: Sent::default(),
            flushed_rev: 0,
            updates,
            feeds: Vec::new(),
        };
        self.views.lock().unwrap().insert(id, view);
        id
    }

    fn add_feed(&self, view: u32, feed: JoinHandle<()>) {
        match self.views.lock().unwrap().get_mut(&view) {
            Some(view) => view.feeds.push(feed),
            None => feed.abort(),
        }
    }

    fn flush(&self) {
        for view in self.views.lock().unwrap().values_mut() {
            if view.store.rev() == view.flushed_rev {
                continue;
            }
            view.flushed_rev = view.store.rev();
            if let Some(update) = view.store.update(&mut view.sent) {
                let json = serde_json::to_string(&update).expect("a window serializes");
                // A failed send means the webview is gone; close_table drops the view.
                let _ = view.updates.send(json.into());
            }
        }
    }
}

pub fn flush_every_batch(app: AppHandle) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(BATCH);
            app.state::<TableViews>().flush();
        }
    });
}

/// Opens a view of every `group`/`kind` object of `context`, in `namespace` for a namespaced kind, else in all
/// namespaces, fed by the shared watch of the kind there. Its changes go to `updates`.
#[tauri::command]
pub async fn open_table(
    app: AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    group: String,
    kind: String,
    namespace: Option<String>,
    updates: Channel<InvokeResponseBody>,
) -> Result<u32, ConnectError> {
    let kinds = watches.kinds(&context).await?;
    let served = kinds
        .iter()
        .find(|served| served.resource.group == group && served.resource.kind == kind)
        .ok_or_else(|| ConnectError::Failed {
            message: format!("{context} does not serve {kind} in the API group \"{group}\""),
        })?;
    // shortcut: the rules are read when the list opens; a list opened before a rule changed keeps the old ones until
    // it opens again.
    let rules = crate::provenance_rules(&app, &context)?;
    let metrics = if group.is_empty() && matches!(kind.as_str(), "Pod" | "Node") {
        Some(watches.client(&context).await?)
    } else {
        None
    };
    let namespace = namespace.filter(|_| served.namespaced);
    let mut watch = watches
        .subscribe(&context, &served.resource, namespace.as_deref())
        .await?;
    let views = app.state::<TableViews>();
    let id = views.open(&kind, rules, updates);
    let feeder = app.clone();
    let feed = tauri::async_runtime::spawn(async move {
        while let Some(update) = watch.updates.recv().await {
            if !feeder.state::<TableViews>().apply(id, update) {
                break;
            }
        }
    });
    views.add_feed(id, feed);
    if let Some(client) = metrics {
        let (reader, feeder) = (app.clone(), app.clone());
        let scope = move || {
            let mut scope = None;
            reader
                .state::<TableViews>()
                .with_store(id, |store| scope = Some(store.metrics_scope()));
            scope
        };
        let usage = list_metrics::follow(client, kind == "Node", scope, move |usage| {
            feeder
                .state::<TableViews>()
                .with_store(id, |store| store.set_usage(usage))
        });
        views.add_feed(id, tauri::async_runtime::spawn(usage));
    }
    Ok(id)
}

/// The entries from `offset`, at most `limit` of them (the visible ones plus overscan), after sorting and filtering,
/// grouped by owner with `grouping`. Later updates on the view's channel cover this window.
#[tauri::command]
pub fn table_window(
    views: State<TableViews>,
    view: u32,
    offset: usize,
    limit: usize,
    sort: Option<Sort>,
    filter: Option<Filter>,
    grouping: Option<Grouping>,
) -> Result<Response, String> {
    let mut views = views.views.lock().unwrap();
    let view = views.get_mut(&view).ok_or("no such table view")?;
    view.store
        .set_query(sort.unwrap_or_default(), filter.unwrap_or_default())?;
    view.store.set_grouping(grouping);
    view.flushed_rev = view.store.rev();
    let window = view.store.window(offset, limit, &mut view.sent);
    Ok(Response::new(
        serde_json::to_string(&window).map_err(|error| error.to_string())?,
    ))
}

#[tauri::command]
pub fn close_table(views: State<TableViews>, view: u32) {
    let closed = views.views.lock().unwrap().remove(&view);
    for feed in closed.into_iter().flat_map(|view| view.feeds) {
        feed.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;
    use tauri::ipc::InvokeResponseBody;

    fn pods(names: &[&str]) -> binnacle_kube::store::Table {
        let rows: Vec<_> = names
            .iter()
            .map(|name| json!({ "cells": [name], "object": { "metadata": { "namespace": "a", "name": name } } }))
            .collect();
        serde_json::from_value(
            json!({ "columnDefinitions": [{ "name": "Name", "type": "string" }], "rows": rows }),
        )
        .unwrap()
    }

    #[test]
    fn flushes_one_update_per_batch_and_only_when_the_window_changed() {
        let sent = Arc::new(Mutex::new(Vec::new()));
        let messages = sent.clone();
        let views = TableViews::default();
        let id = views.open(
            "Pod",
            Vec::new(),
            Channel::new(move |body| {
                if let InvokeResponseBody::Json(json) = body {
                    messages.lock().unwrap().push(json);
                }
                Ok(())
            }),
        );
        views.with_store(id, |store| store.apply_page(pods(&["a", "b", "c"])));
        {
            let mut all = views.views.lock().unwrap();
            let view = all.get_mut(&id).unwrap();
            view.store.window(0, 2, &mut view.sent);
            view.flushed_rev = view.store.rev();
        }

        views.with_store(id, |store| {
            store.apply_page(pods(&["a"]));
            store.apply_page(pods(&["a"]));
        });
        views.flush();
        views.flush();
        views.with_store(id, |store| store.apply_page(pods(&["c"])));
        views.flush();

        let sent = sent.lock().unwrap();
        assert_eq!(sent.len(), 1);
        let update: serde_json::Value = serde_json::from_str(&sent[0]).unwrap();
        assert_eq!(update["total"], 3);
        assert_eq!(update["rows"][0]["name"], "a");
        assert!(!views.with_store(id + 1, |_| ()));
    }
}
