//! List views whose rows live in Rust: the webview asks for a window and gets later changes in 100 ms batches.
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use binnacle_kube::store::{Filter, Sent, Sort, TableStore};
use tauri::ipc::{Channel, InvokeResponseBody, Response};
use tauri::{AppHandle, Manager, State};

/// Changes to a view reach the webview at most this often, several changes to one row as one.
const BATCH: Duration = Duration::from_millis(100);

struct View {
    store: TableStore,
    sent: Sent,
    flushed_rev: u64,
    /// Serialized `Window`s, written straight from the borrowed rows.
    updates: Channel<InvokeResponseBody>,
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

    fn open(&self, updates: Channel<InvokeResponseBody>) -> u32 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let view = View {
            store: TableStore::default(),
            sent: Sent::default(),
            flushed_rev: 0,
            updates,
        };
        self.views.lock().unwrap().insert(id, view);
        id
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

/// Opens an empty view; its rows come from `with_store`, and its changes go to `updates`.
#[tauri::command]
pub fn open_table(views: State<TableViews>, updates: Channel<InvokeResponseBody>) -> u32 {
    views.open(updates)
}

/// The rows from `offset`, at most `limit` of them (the visible ones plus overscan), after sorting and filtering.
/// Later updates on the view's channel cover this window.
#[tauri::command]
pub fn table_window(
    views: State<TableViews>,
    view: u32,
    offset: usize,
    limit: usize,
    sort: Option<Sort>,
    filter: Option<Filter>,
) -> Result<Response, String> {
    let mut views = views.views.lock().unwrap();
    let view = views.get_mut(&view).ok_or("no such table view")?;
    view.store
        .set_query(sort.unwrap_or_default(), filter.unwrap_or_default())?;
    view.flushed_rev = view.store.rev();
    let window = view.store.window(offset, limit, &mut view.sent);
    Ok(Response::new(
        serde_json::to_string(&window).map_err(|error| error.to_string())?,
    ))
}

#[tauri::command]
pub fn close_table(views: State<TableViews>, view: u32) {
    views.views.lock().unwrap().remove(&view);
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
        let id = views.open(Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                messages.lock().unwrap().push(json);
            }
            Ok(())
        }));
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
