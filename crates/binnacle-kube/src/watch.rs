//! One client and one discovery cache per context, and one shared watch per (context, kind, namespace).
//! Watches list and stream rows in the Table format (`includeObject=Metadata`), which the views' row stores read.
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use futures::TryStreamExt;
use kube::config::{Kubeconfig, KubeconfigError};
use kube::core::discovery::verbs;
use kube::core::{ApiResource, DynamicObject, Resource, WatchEvent};
use kube::discovery::{Discovery, Scope};
use kube::{Client, Error};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::{ConnectError, ConnectionOverride, client};

const ACCEPT_TABLE: &str = "application/json;as=Table;g=meta.k8s.io;v=v1,application/json";
// The server ends the watch then and the manager resumes it, like the kube-rs watcher does.
const WATCH_TIMEOUT_SECONDS: u32 = 290;
const MAX_RETRY_DELAY: Duration = Duration::from_secs(30);

/// The Advanced settings of a cluster that drive its watches.
#[derive(Debug, Clone)]
pub struct WatchSettings {
    /// How long a watch stays open after the last view that shows it leaves.
    pub linger: Duration,
    /// Rows per page of the first list.
    pub page_size: u32,
    /// How long the kinds of a context are reused before discovery runs again.
    pub discovery_refresh: Duration,
}

impl Default for WatchSettings {
    fn default() -> Self {
        Self {
            linger: Duration::from_secs(30),
            page_size: 500,
            discovery_refresh: Duration::from_secs(300),
        }
    }
}

/// A kind the cluster serves and lets clients list and watch.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Kind {
    #[serde(flatten)]
    pub resource: ApiResource,
    pub namespaced: bool,
}

/// What a view receives from its watch. Tables carry `columnDefinitions` in pages, and in the first event at most.
#[derive(Debug, Clone)]
pub enum Update {
    /// A page of the list. A view that joins a running watch first gets one page with every row so far.
    Page(Value),
    /// An added, modified or deleted row.
    Event(WatchEvent<Value>),
    /// The resourceVersion expired and the watch lists again: drop the rows, pages follow.
    Relisted,
    /// The list or watch request failed; the watch retries with a growing delay.
    Failed(ConnectError),
}

/// A view's handle on a shared watch. Dropping it leaves the watch, which stops `linger` after the last view leaves;
/// drop it inside the Tokio runtime.
pub struct Subscription {
    pub updates: mpsc::UnboundedReceiver<Update>,
    manager: Arc<Inner>,
    key: Key,
}

#[derive(Clone)]
pub struct WatchManager {
    inner: Arc<Inner>,
}

/// The kinds of a context and when discovery found them.
type Discovered = (Instant, Arc<Vec<Kind>>);

struct Inner {
    kubeconfig: Mutex<Kubeconfig>,
    overrides: Mutex<HashMap<String, ConnectionOverride>>,
    settings: WatchSettings,
    clients: Mutex<HashMap<String, Client>>,
    kinds: Mutex<HashMap<String, Discovered>>,
    watches: Mutex<HashMap<Key, Watch>>,
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct Key {
    context: String,
    resource: ApiResource,
    namespace: Option<String>,
}

struct Watch {
    views: usize,
    /// Counts the views that left, so a linger timer knows whether another view came and went meanwhile.
    leaves: u64,
    rows: Arc<Mutex<Rows>>,
    task: tokio::task::AbortHandle,
}

/// The rows of a watch, kept to give a joining view what the others already have.
#[derive(Default)]
struct Rows {
    columns: Option<Value>,
    rows: HashMap<String, Value>,
    subscribers: Vec<mpsc::UnboundedSender<Update>>,
}

impl WatchManager {
    pub fn new(
        kubeconfig: Kubeconfig,
        overrides: HashMap<String, ConnectionOverride>,
        settings: WatchSettings,
    ) -> Self {
        Self {
            inner: Arc::new(Inner {
                kubeconfig: Mutex::new(kubeconfig),
                overrides: Mutex::new(overrides),
                settings,
                clients: Default::default(),
                kinds: Default::default(),
                watches: Default::default(),
            }),
        }
    }

    /// Adds the contexts of `more` that the kubeconfig does not name yet.
    pub fn add_kubeconfig(&self, more: Kubeconfig) -> Result<(), KubeconfigError> {
        let mut kubeconfig = self.inner.kubeconfig.lock().unwrap();
        *kubeconfig = std::mem::take(&mut *kubeconfig).merge(more)?;
        Ok(())
    }

    /// The client of `context`, built on first use. A failed connection is not kept, so the next call tries again.
    pub async fn client(&self, context: &str) -> Result<Client, ConnectError> {
        if let Some(client) = self.inner.clients.lock().unwrap().get(context) {
            return Ok(client.clone());
        }
        let overrides = self
            .inner
            .overrides
            .lock()
            .unwrap()
            .get(context)
            .cloned()
            .unwrap_or_default();
        let kubeconfig = self.inner.kubeconfig.lock().unwrap().clone();
        let client = client(&kubeconfig, context, &overrides).await?;
        self.inner
            .clients
            .lock()
            .unwrap()
            .insert(context.into(), client.clone());
        Ok(client)
    }

    /// Replaces the overrides of `context`: the views opened after it connect with them, the open watches keep their
    /// connection.
    pub fn set_override(&self, context: &str, overrides: ConnectionOverride) {
        self.inner
            .overrides
            .lock()
            .unwrap()
            .insert(context.into(), overrides);
        self.inner.clients.lock().unwrap().remove(context);
    }

    /// The kinds `context` serves with list and watch, at their preferred version. Kinds the cluster does not serve
    /// are not in it. Discovery runs again once the cached result is older than `discovery_refresh`.
    pub async fn kinds(&self, context: &str) -> Result<Arc<Vec<Kind>>, ConnectError> {
        if let Some((at, kinds)) = self.inner.kinds.lock().unwrap().get(context)
            && at.elapsed() < self.inner.settings.discovery_refresh
        {
            return Ok(kinds.clone());
        }
        let client = self.client(context).await?;
        // Aggregated discovery takes two requests instead of one per group, but needs Kubernetes 1.26.
        let discovery = match Discovery::new(client.clone()).run_aggregated().await {
            Ok(discovery) => discovery,
            Err(_) => Discovery::new(client).run().await?,
        };
        let kinds: Arc<Vec<Kind>> = Arc::new(
            discovery
                .groups()
                .flat_map(|group| group.recommended_resources())
                .filter(|(_, caps)| {
                    caps.supports_operation(verbs::LIST) && caps.supports_operation(verbs::WATCH)
                })
                .map(|(resource, caps)| Kind {
                    resource,
                    namespaced: caps.scope == Scope::Namespaced,
                })
                .collect(),
        );
        self.inner
            .kinds
            .lock()
            .unwrap()
            .insert(context.into(), (Instant::now(), kinds.clone()));
        Ok(kinds)
    }

    /// Joins the watch of `resource` in `namespace` (every namespace when `None`), and starts it if no view has it.
    pub async fn subscribe(
        &self,
        context: &str,
        resource: &ApiResource,
        namespace: Option<&str>,
    ) -> Result<Subscription, ConnectError> {
        let client = self.client(context).await?;
        let key = Key {
            context: context.into(),
            resource: resource.clone(),
            namespace: namespace.map(Into::into),
        };
        let (sender, updates) = mpsc::unbounded_channel();
        let mut watches = self.inner.watches.lock().unwrap();
        let watch = watches.entry(key.clone()).or_insert_with(|| {
            let rows = Arc::new(Mutex::new(Rows::default()));
            let path = DynamicObject::url_path(resource, namespace);
            let page_size = self.inner.settings.page_size;
            let task = tokio::spawn(run(client, path, page_size, rows.clone()));
            Watch {
                views: 0,
                leaves: 0,
                rows,
                task: task.abort_handle(),
            }
        });
        watch.views += 1;
        let mut rows = watch.rows.lock().unwrap();
        if let Some(columns) = &rows.columns {
            let snapshot = json!({
                "kind": "Table",
                "apiVersion": "meta.k8s.io/v1",
                "metadata": {},
                "columnDefinitions": columns,
                "rows": rows.rows.values().collect::<Vec<_>>(),
            });
            let _ = sender.send(Update::Page(snapshot));
        }
        rows.subscribers.push(sender);
        drop(rows);
        Ok(Subscription {
            updates,
            manager: self.inner.clone(),
            key,
        })
    }

    /// The watches open now, including the ones lingering after their last view left.
    pub fn open_watches(&self) -> usize {
        self.inner.watches.lock().unwrap().len()
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        let mut watches = self.manager.watches.lock().unwrap();
        let Some(watch) = watches.get_mut(&self.key) else {
            return;
        };
        watch.views -= 1;
        watch.leaves += 1;
        if watch.views > 0 {
            return;
        }
        let (manager, key, leaves) = (
            Arc::downgrade(&self.manager),
            self.key.clone(),
            watch.leaves,
        );
        tokio::spawn(stop_after_linger(manager, key, leaves));
    }
}

async fn stop_after_linger(manager: Weak<Inner>, key: Key, leaves: u64) {
    let Some(linger) = manager.upgrade().map(|inner| inner.settings.linger) else {
        return;
    };
    tokio::time::sleep(linger).await;
    let Some(manager) = manager.upgrade() else {
        return;
    };
    let mut watches = manager.watches.lock().unwrap();
    if watches
        .get(&key)
        .is_some_and(|watch| watch.views == 0 && watch.leaves == leaves)
    {
        watches.remove(&key).unwrap().task.abort();
    }
}

impl Drop for Inner {
    fn drop(&mut self) {
        for watch in self.watches.get_mut().unwrap().values() {
            watch.task.abort();
        }
    }
}

impl Rows {
    fn send(&mut self, update: Update) {
        self.subscribers
            .retain(|subscriber| subscriber.send(update.clone()).is_ok());
    }

    fn upsert(&mut self, table: &mut Value) {
        for row in table["rows"].as_array_mut().into_iter().flatten() {
            // managedFields are most of the bytes of a row and no view shows them.
            if let Some(meta) = row["object"]["metadata"].as_object_mut() {
                meta.remove("managedFields");
            }
            self.rows.insert(row_key(row), row.clone());
        }
    }
}

/// The uid, or namespace/name when the server sends none.
fn row_key(row: &Value) -> String {
    let meta = &row["object"]["metadata"];
    match meta["uid"].as_str() {
        Some(uid) => uid.into(),
        None => format!(
            "{}/{}",
            meta["namespace"].as_str().unwrap_or_default(),
            meta["name"].as_str().unwrap_or_default()
        ),
    }
}

pub(crate) fn table_request(uri: &str) -> http::Request<Vec<u8>> {
    http::Request::get(uri)
        .header(http::header::ACCEPT, ACCEPT_TABLE)
        .body(Vec::new())
        .expect("the path comes from an ApiResource")
}

fn expired(error: &Error) -> bool {
    matches!(error, Error::Api(status) if status.code == 410)
}

/// Lists once, then watches from the last resourceVersion until aborted. It lists again only when that version
/// expired.
async fn run(client: Client, path: String, page_size: u32, rows: Arc<Mutex<Rows>>) {
    let mut version: Option<String> = None;
    let mut retry_delay = Duration::from_secs(1);
    loop {
        let result = match version.as_mut() {
            None => list(&client, &path, page_size, &rows).await.map(|listed| {
                version = Some(listed);
            }),
            Some(current) => watch(&client, &path, current, &rows).await,
        };
        match result {
            Ok(()) => retry_delay = Duration::from_secs(1),
            Err(error) if expired(&error) => version = None,
            Err(error) => {
                rows.lock().unwrap().send(Update::Failed(error.into()));
                tokio::time::sleep(retry_delay).await;
                retry_delay = (retry_delay * 2).min(MAX_RETRY_DELAY);
            }
        }
    }
}

/// Lists in pages of `page_size` rows and returns the resourceVersion of the list.
async fn list(
    client: &Client,
    path: &str,
    page_size: u32,
    rows: &Mutex<Rows>,
) -> Result<String, Error> {
    let mut next = String::new();
    let mut first = true;
    loop {
        let uri = format!("{path}?limit={page_size}&includeObject=Metadata&continue={next}");
        let mut page: Value = client.request(table_request(&uri)).await?;
        let mut rows = rows.lock().unwrap();
        if first {
            if rows.columns.is_some() {
                rows.rows.clear();
                rows.send(Update::Relisted);
            }
            rows.columns = Some(page["columnDefinitions"].clone());
            first = false;
        }
        rows.upsert(&mut page);
        next = page["metadata"]["continue"]
            .as_str()
            .unwrap_or_default()
            .into();
        let version = page["metadata"]["resourceVersion"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        rows.send(Update::Page(page));
        if next.is_empty() {
            return Ok(version);
        }
    }
}

/// Watches from `version` and keeps it at the last event or bookmark. It returns when the stream ends: the server
/// timeout or a dropped connection, which the caller resumes from `version`.
async fn watch(
    client: &Client,
    path: &str,
    version: &mut String,
    rows: &Mutex<Rows>,
) -> Result<(), Error> {
    let uri = format!(
        "{path}?watch=true&allowWatchBookmarks=true&includeObject=Metadata&timeoutSeconds={WATCH_TIMEOUT_SECONDS}&resourceVersion={version}"
    );
    let events = client.request_events::<Value>(table_request(&uri)).await?;
    let mut events = std::pin::pin!(events);
    while let Ok(Some(event)) = events.try_next().await {
        // One lock per event, so a view that joins meanwhile sees the rows either before or after it.
        let mut rows = rows.lock().unwrap();
        let event = match event {
            WatchEvent::Bookmark(bookmark) => {
                *version = bookmark.metadata.resource_version;
                continue;
            }
            WatchEvent::Error(status) => return Err(Error::Api(status)),
            WatchEvent::Added(mut table) => {
                rows.upsert(&mut table);
                WatchEvent::Added(table)
            }
            WatchEvent::Modified(mut table) => {
                rows.upsert(&mut table);
                WatchEvent::Modified(table)
            }
            WatchEvent::Deleted(table) => {
                for row in table["rows"].as_array().into_iter().flatten() {
                    rows.rows.remove(&row_key(row));
                }
                WatchEvent::Deleted(table)
            }
        };
        if let WatchEvent::Added(table) | WatchEvent::Modified(table) | WatchEvent::Deleted(table) =
            &event
        {
            set_version(version, table);
        }
        rows.send(Update::Event(event));
    }
    Ok(())
}

fn set_version(version: &mut String, table: &Value) {
    if let Some(row_version) = table
        .pointer("/rows/0/object/metadata/resourceVersion")
        .and_then(Value::as_str)
    {
        *version = row_version.into();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn connects_with_the_overrides_set_after_the_first_connection() {
        let kubeconfig = Kubeconfig::from_yaml(
            r#"
apiVersion: v1
kind: Config
clusters:
  - name: lab
    cluster: { server: "https://127.0.0.1:1" }
contexts:
  - name: lab
    context: { cluster: lab, user: admin }
users:
  - name: admin
    user: { token: secret }
"#,
        )
        .unwrap();
        let manager = WatchManager::new(kubeconfig, HashMap::new(), WatchSettings::default());
        manager.client("lab").await.unwrap();

        manager.set_override(
            "lab",
            ConnectionOverride {
                certificate_authority: Some("/missing/ca.pem".into()),
                ..Default::default()
            },
        );

        assert!(manager.client("lab").await.is_err());
    }
}
