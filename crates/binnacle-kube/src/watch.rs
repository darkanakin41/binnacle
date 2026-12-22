//! One client and one discovery cache per context, and one shared watch per (context, kind, namespace).
//! Watches list and stream rows in the Table format (`includeObject=Metadata`), which the views' row stores read.
//! Core events come with their whole object, which names the object they are about, and are capped.
use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures::future::{BoxFuture, Shared};
use futures::{FutureExt, Stream, StreamExt, TryStreamExt};
use kube::config::Kubeconfig;
use kube::core::discovery::verbs;
use kube::core::{ApiResource, DynamicObject, Resource, WatchEvent};
use kube::discovery::{Discovery, Scope};
use kube::{Client, Error};
use serde_json::Value;
use tokio::sync::{Notify, mpsc};

use crate::identity::{Identity, review};
use crate::store::{Column, Page, RowData, Table};
use crate::{ConnectError, ConnectionOverride, Impersonation, client_as, same_target};

const ACCEPT_TABLE: &str = "application/json;as=Table;g=meta.k8s.io;v=v1,application/json";
// The server ends the watch then and the manager resumes it, like the kube-rs watcher does.
const WATCH_TIMEOUT_SECONDS: u32 = 290;
/// A watch that receives nothing for this long lost its connection: a healthy one ends before.
const SILENCE: Duration = Duration::from_secs(300);
/// A login plugin may wait for the user to sign in in the browser; one that takes longer is stuck, and would hold up
/// every request of its context.
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);
const RETRY_DELAY: Duration = Duration::from_secs(1);
const MAX_RETRY_DELAY: Duration = Duration::from_secs(30);
/// A watch that ends sooner is not resumed at once, so a server that closes every watch is not flooded.
const SHORT_WATCH: Duration = Duration::from_secs(1);

/// The Advanced settings of a cluster that drive its watches.
#[derive(Debug, Clone)]
pub struct WatchSettings {
    /// How long a watch stays open after the last view that shows it leaves.
    pub linger: Duration,
    /// Rows per page of the first list.
    pub page_size: u32,
    /// How long the kinds of a context are reused before discovery runs again.
    pub discovery_refresh: Duration,
    /// The events a watch keeps, the ones that happened last; a busy cluster sends events without end.
    pub max_events: usize,
}

impl Default for WatchSettings {
    fn default() -> Self {
        Self {
            linger: Duration::from_secs(30),
            page_size: 500,
            discovery_refresh: Duration::from_secs(300),
            max_events: 2000,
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

/// What a view receives from its watch. Every view gets the same rows, which nothing copies. Pages carry the columns, and
/// the first event at most.
#[derive(Debug, Clone)]
pub enum Update {
    /// A page of the list. A view that joins a running watch first gets the rows so far, in pages too.
    Page(Arc<Page>),
    /// An added, modified or deleted row.
    Event(WatchEvent<Arc<Page>>),
    /// The resourceVersion expired and the watch lists again: drop the rows, pages follow.
    Relisted,
    /// The list or watch request failed; the rows stay, and the watch retries with a growing delay.
    Failed(Outage),
    /// The watch reached the cluster again after a failure.
    Live,
}

/// Why a watch is down, since when, and when it tries again; times in ms since the Unix epoch.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outage {
    pub error: ConnectError,
    /// The failures in a row, this one included.
    pub attempt: u32,
    /// When the first of those failures happened: the rows are as of then.
    pub since: u64,
    pub retry_at: u64,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, serde::Serialize)]
pub struct WatchCounts {
    pub watches: usize,
    pub objects: usize,
    pub down: usize,
}

/// What the follower of one object hears of it.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ObjectChange {
    /// The object is now at this resourceVersion; the first one tells the version it had when the follower joined.
    Changed(String),
    Deleted,
    /// The user may not watch the object, or the cluster refused the connection: nothing more comes.
    Unwatched,
}

/// A view's handle on a shared watch.
pub struct Subscription {
    pub updates: mpsc::UnboundedReceiver<Update>,
    _lease: Lease,
}

/// Keeps a watch open. Dropping it leaves the watch, which stops `linger` after the last view leaves; drop it inside
/// the Tokio runtime.
struct Lease {
    manager: Arc<Inner>,
    key: Key,
    /// The rows of the watch it joined, to tell it from a later watch of the same key.
    rows: Arc<Mutex<Rows>>,
}

#[derive(Clone)]
pub struct WatchManager {
    inner: Arc<Inner>,
}

/// The kinds of a context, the identity epoch discovery asked in, and when it found them.
type Discovered = (u64, Instant, Arc<Vec<Kind>>);

/// A client, or the build of one that its callers wait for together.
type SharedClient = Shared<BoxFuture<'static, Result<Client, ConnectError>>>;

struct Inner {
    kubeconfig: Mutex<Kubeconfig>,
    overrides: Mutex<HashMap<String, ConnectionOverride>>,
    /// Who each context impersonates, and its identity epoch: how many times its identity changed. Never saved: it
    /// lasts until the user changes it or the app stops.
    impersonations: Mutex<HashMap<String, (u64, Option<Impersonation>)>>,
    settings: WatchSettings,
    /// Each with the identity epoch it acts in. Taken before the locks of what a client is built from.
    clients: Mutex<HashMap<String, (u64, SharedClient)>>,
    kinds: Mutex<HashMap<String, Discovered>>,
    watches: Mutex<HashMap<Key, Watch>>,
    /// Wakes the failed watches of a context before their delay is up.
    retries: Mutex<HashMap<String, Arc<Notify>>>,
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct Key {
    context: String,
    resource: ApiResource,
    namespace: Option<String>,
    /// The one object a detail watches; None for every object.
    name: Option<String>,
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
    columns: Option<Vec<Column>>,
    rows: HashMap<Arc<str>, Arc<RowData>>,
    subscribers: Vec<mpsc::UnboundedSender<Update>>,
    followers: Vec<Follower>,
    /// Events only: the most rows kept, and the keys by when the row last happened, the oldest first.
    cap: Option<usize>,
    by_time: BTreeSet<(String, Arc<str>)>,
    /// Set while the watch is down, for the views that join meanwhile.
    outage: Option<Outage>,
}

/// A detail that follows one object of a watch.
struct Follower {
    namespace: String,
    name: String,
    changes: mpsc::UnboundedSender<ObjectChange>,
    /// The watch has the object; a list that ends without it says it was deleted.
    found: bool,
}

impl Follower {
    fn follows(&self, row: &RowData) -> bool {
        row.name == self.name && row.namespace == self.namespace
    }

    fn changed(&mut self, row: &RowData) {
        self.found = true;
        self.tell(ObjectChange::Changed(row.resource_version.clone()));
    }

    fn deleted(&mut self) {
        self.found = false;
        self.tell(ObjectChange::Deleted);
    }

    /// A failed send means the detail closed; the next follower that joins drops this one.
    fn tell(&self, change: ObjectChange) {
        let _ = self.changes.send(change);
    }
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
                impersonations: Default::default(),
                settings,
                clients: Default::default(),
                kinds: Default::default(),
                watches: Default::default(),
                retries: Default::default(),
            }),
        }
    }

    /// Replaces the kubeconfig. A context that now connects to another server or with another login gets a new client;
    /// its open watches keep their connection.
    pub fn set_kubeconfig(&self, kubeconfig: Kubeconfig) {
        let mut clients = self.inner.clients.lock().unwrap();
        let mut current = self.inner.kubeconfig.lock().unwrap();
        clients.retain(|context, _| same_target(&current, &kubeconfig, context));
        *current = kubeconfig;
    }

    /// The client of `context`, built on first use and once for the calls that wait for it. A failed connection is not
    /// kept, so the next call tries again.
    pub async fn client(&self, context: &str) -> Result<Client, ConnectError> {
        Ok(self.epoch_client(context).await?.1)
    }

    /// The client of `context` with the identity epoch it acts in, to tell an answer of the identity the user left.
    pub async fn epoch_client(&self, context: &str) -> Result<(u64, Client), ConnectError> {
        let (epoch, client) = {
            let mut clients = self.inner.clients.lock().unwrap();
            let (epoch, impersonation) = self
                .inner
                .impersonations
                .lock()
                .unwrap()
                .get(context)
                .cloned()
                .unwrap_or_default();
            match clients.get(context) {
                // Skips a client of the identity the user left that `impersonate` did not drop yet, so the epoch only
                // grows.
                Some((kept, client)) if *kept == epoch => (epoch, client.clone()),
                _ => {
                    let kubeconfig = self.inner.kubeconfig.lock().unwrap().clone();
                    let overrides = self.overrides(context);
                    let name = context.to_owned();
                    let client = shared_client(async move {
                        client_as(&kubeconfig, &name, &overrides, impersonation.as_ref()).await
                    });
                    clients.insert(context.into(), (epoch, client.clone()));
                    (epoch, client)
                }
            }
        };
        let built = client.clone().await;
        if built.is_err() {
            let mut clients = self.inner.clients.lock().unwrap();
            // Another call may have started a new build since.
            if clients
                .get(context)
                .is_some_and(|(_, kept)| kept.ptr_eq(&client))
            {
                clients.remove(context);
            }
        }
        Ok((epoch, built?))
    }

    /// Has the next request of `context` build a client again, which runs its login plugin again.
    pub fn forget_client(&self, context: &str) {
        self.inner.clients.lock().unwrap().remove(context);
    }

    /// The client of `context` as `epoch_client` gives it, for a retry of an answer of the identity the user left: its
    /// epoch must be newer than `asked_in`, the epoch of the last try, which it then becomes. A retry in no newer epoch
    /// fails, so a bug that keeps the epoch fails instead of asking forever.
    pub async fn newer_epoch_client(
        &self,
        context: &str,
        asked_in: &mut Option<u64>,
    ) -> Result<(u64, Client), ConnectError> {
        let (epoch, client) = self.epoch_client(context).await?;
        if asked_in.replace(epoch).is_some_and(|last| epoch <= last) {
            return Err(ConnectError::Failed {
                message: format!(
                    "{context} answered as the identity the user left, and its identity epoch did not grow"
                ),
            });
        }
        Ok((epoch, client))
    }

    /// How many times the identity of `context` changed.
    pub fn identity_epoch(&self, context: &str) -> u64 {
        self.inner
            .impersonations
            .lock()
            .unwrap()
            .get(context)
            .map_or(0, |(epoch, _)| *epoch)
    }

    /// Who `context` impersonates now, if anyone.
    pub fn impersonation(&self, context: &str) -> Option<Impersonation> {
        self.inner
            .impersonations
            .lock()
            .unwrap()
            .get(context)
            .and_then(|(_, impersonation)| impersonation.clone())
    }

    /// Has every request of `context` act as `impersonation`, or as the kubeconfig user for None, and stops its watches
    /// so the views open them again as that identity. When the cluster refuses the impersonation, nothing changes.
    pub async fn impersonate(
        &self,
        context: &str,
        impersonation: Option<Impersonation>,
    ) -> Result<Identity, ConnectError> {
        if let Some(wanted) = &impersonation {
            let overrides = self.overrides(context);
            let kubeconfig = self.inner.kubeconfig.lock().unwrap().clone();
            let client = client_as(&kubeconfig, context, &overrides, Some(wanted)).await?;
            // The API server checks the impersonate right on any request; this one also names the identity.
            review(&client).await?;
        }
        {
            // `join` compares a client's epoch under this lock, so no watch opens as the old identity after it.
            let mut watches = self.inner.watches.lock().unwrap();
            {
                let mut all = self.inner.impersonations.lock().unwrap();
                let (epoch, current) = all.entry(context.into()).or_default();
                *epoch += 1;
                *current = impersonation;
            }
            self.inner.clients.lock().unwrap().remove(context);
            watches.retain(|key, watch| {
                let kept = key.context != context;
                if !kept {
                    watch.task.abort();
                }
                kept
            });
        }
        self.identity(context).await
    }

    /// Who `context` acts as: the API server's answer, else the impersonated user or the kubeconfig user name.
    pub async fn identity(&self, context: &str) -> Result<Identity, ConnectError> {
        let (reviewed, impersonation) = self
            .ask_as_current(context, |client| async move { review(&client).await })
            .await?;
        let (user, groups) = match (reviewed, &impersonation) {
            (Ok(Some(found)), _) => found,
            (_, Some(Impersonation { user, groups })) => (user.clone(), groups.clone()),
            _ => (self.kubeconfig_user(context), Vec::new()),
        };
        Ok(Identity {
            user,
            groups,
            impersonated: impersonation.is_some(),
        })
    }

    /// What `ask` answers as the identity of `context` now, with who that identity impersonates. An answer asked as an
    /// identity the user left since is dropped: `ask` runs again as the identity of the context now.
    pub async fn ask_as_current<T, F: Future<Output = T>>(
        &self,
        context: &str,
        ask: impl Fn(Client) -> F,
    ) -> Result<(T, Option<Impersonation>), ConnectError> {
        let mut asked_in = None;
        loop {
            let (epoch, client) = self.newer_epoch_client(context, &mut asked_in).await?;
            let answer = ask(client).await;
            // The epoch and its impersonation are read under one lock, so the answer never pairs with another identity.
            let (current, impersonation) = self
                .inner
                .impersonations
                .lock()
                .unwrap()
                .get(context)
                .cloned()
                .unwrap_or_default();
            if current == epoch {
                return Ok((answer, impersonation));
            }
        }
    }

    fn kubeconfig_user(&self, context: &str) -> String {
        let kubeconfig = self.inner.kubeconfig.lock().unwrap();
        kubeconfig
            .contexts
            .iter()
            .find(|named| named.name == context)
            .and_then(|named| named.context.as_ref()?.user.clone())
            .unwrap_or_default()
    }

    fn overrides(&self, context: &str) -> ConnectionOverride {
        self.inner
            .overrides
            .lock()
            .unwrap()
            .get(context)
            .cloned()
            .unwrap_or_default()
    }

    /// Replaces the overrides of `context`: the views opened after it connect with them, the open watches keep their
    /// connection. The same overrides keep the client.
    pub fn set_override(&self, context: &str, overrides: ConnectionOverride) {
        if self.overrides(context) == overrides {
            return;
        }
        self.inner
            .overrides
            .lock()
            .unwrap()
            .insert(context.into(), overrides);
        self.forget_client(context);
    }

    /// The kinds `context` serves with list and watch, at their preferred version. Kinds the cluster does not serve
    /// are not in it. Discovery runs again once the cached result is older than `discovery_refresh`.
    pub async fn kinds(&self, context: &str) -> Result<Arc<Vec<Kind>>, ConnectError> {
        self.kinds_from(context, Self::discover).await
    }

    /// The kinds of `context` from the cache, else from `discover` and kept. A discovery asked as an identity the user
    /// left since is neither kept nor returned: `discover` runs again as the identity of the context now.
    async fn kinds_from<F: Future<Output = Result<Arc<Vec<Kind>>, ConnectError>>>(
        &self,
        context: &str,
        discover: impl Fn(Client) -> F,
    ) -> Result<Arc<Vec<Kind>>, ConnectError> {
        let mut asked_in = None;
        loop {
            if let Some((epoch, at, kinds)) = self.inner.kinds.lock().unwrap().get(context)
                && *epoch == self.identity_epoch(context)
                && at.elapsed() < self.inner.settings.discovery_refresh
            {
                return Ok(kinds.clone());
            }
            let (epoch, client) = self.newer_epoch_client(context, &mut asked_in).await?;
            let kinds = discover(client).await?;
            // Compared and kept under one lock, so no discovery of the old identity is kept once the epoch moved on.
            let mut all = self.inner.kinds.lock().unwrap();
            if self.identity_epoch(context) == epoch {
                all.insert(context.into(), (epoch, Instant::now(), kinds.clone()));
                return Ok(kinds);
            }
        }
    }

    /// The kinds `client` lists and watches, at their preferred version.
    async fn discover(client: Client) -> Result<Arc<Vec<Kind>>, ConnectError> {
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
        Ok(kinds)
    }

    /// Joins the watch of `resource` in `namespace` (every namespace when `None`), and starts it if no view has it.
    pub async fn subscribe(
        &self,
        context: &str,
        resource: &ApiResource,
        namespace: Option<&str>,
    ) -> Result<Subscription, ConnectError> {
        loop {
            let (epoch, client) = self.epoch_client(context).await?;
            if let Some(subscription) = self.join(context, resource, namespace, epoch, client) {
                return Ok(subscription);
            }
        }
    }

    /// Joins the watch as `subscribe` does, unless the identity of `context` changed since `epoch`, the one `client`
    /// acts in.
    fn join(
        &self,
        context: &str,
        resource: &ApiResource,
        namespace: Option<&str>,
        epoch: u64,
        client: Client,
    ) -> Option<Subscription> {
        let key = Key {
            context: context.into(),
            resource: resource.clone(),
            namespace: namespace.map(Into::into),
            name: None,
        };
        let lease = self.lease(key, epoch, client)?;
        let (sender, updates) = mpsc::unbounded_channel();
        lease
            .rows
            .lock()
            .unwrap()
            .join(sender, self.inner.settings.page_size as usize);
        Some(Subscription {
            updates,
            _lease: lease,
        })
    }

    /// Tells `tell` each change of the object `name` in `namespace` (empty for a cluster-scoped kind), until it is
    /// unwatched. It listens to a watch of the kind that has the object, without keeping that watch open, else to a
    /// watch of the object alone.
    pub async fn follow_object(
        &self,
        context: &str,
        kind: &Kind,
        namespace: &str,
        name: &str,
        mut tell: impl FnMut(ObjectChange),
    ) {
        loop {
            let Ok((epoch, client)) = self.epoch_client(context).await else {
                return tell(ObjectChange::Unwatched);
            };
            let Some((mut changes, _lease)) =
                self.follow(context, kind, namespace, name, epoch, client)
            else {
                continue;
            };
            // It ends with the watch of the kind, whose last list closed.
            while let Some(change) = changes.recv().await {
                let unwatched = change == ObjectChange::Unwatched;
                tell(change);
                if unwatched {
                    return;
                }
            }
        }
    }

    /// The changes of one object, with the lease of its watch when it has one of its own. None when the identity of
    /// `context` changed since `epoch`, the one `client` acts in.
    fn follow(
        &self,
        context: &str,
        kind: &Kind,
        namespace: &str,
        name: &str,
        epoch: u64,
        client: Client,
    ) -> Option<(mpsc::UnboundedReceiver<ObjectChange>, Option<Lease>)> {
        let (sender, changes) = mpsc::unbounded_channel();
        let follower = Follower {
            namespace: namespace.into(),
            name: name.into(),
            changes: sender,
            found: false,
        };
        let namespace = kind.namespaced.then(|| namespace.to_owned());
        let key = |namespace, name| Key {
            context: context.into(),
            resource: kind.resource.clone(),
            namespace,
            name,
        };
        let shared: Vec<_> = {
            let watches = self.inner.watches.lock().unwrap();
            if self.identity_epoch(context) != epoch {
                return None;
            }
            [key(None, None), key(namespace.clone(), None)]
                .iter()
                .filter_map(|key| Some(watches.get(key)?.rows.clone()))
                .collect()
        };
        for rows in shared {
            let mut rows = rows.lock().unwrap();
            // A capped watch deletes rows whose object lives on, and one without the object may only be late.
            if rows.cap.is_none() && rows.rows.values().any(|row| follower.follows(row)) {
                rows.follow(follower);
                return Some((changes, None));
            }
        }
        let lease = self.lease(key(namespace, Some(name.into())), epoch, client)?;
        lease.rows.lock().unwrap().follow(follower);
        Some((changes, Some(lease)))
    }

    /// Joins the watch of `key`, and starts it if no view has it. None when the identity of its context changed since
    /// `epoch`, the one `client` acts in.
    fn lease(&self, key: Key, epoch: u64, client: Client) -> Option<Lease> {
        let Key {
            context,
            resource,
            namespace,
            name,
        } = &key;
        let retry = self.retry_signal(context);
        let mut watches = self.inner.watches.lock().unwrap();
        // Under the lock `impersonate` takes to stop the watches of the old identity.
        if self.identity_epoch(context) != epoch {
            return None;
        }
        let watch = watches.entry(key.clone()).or_insert_with(|| {
            let events = name.is_none() && resource.group.is_empty() && resource.kind == "Event";
            let cells: Option<fn(&mut Value)> = if name.is_some() {
                None
            } else if crate::certmanager::is_certificate(resource) {
                Some(crate::certmanager::add_validity)
            } else if crate::argo::is_application(resource) {
                Some(crate::argo::set_columns)
            } else if crate::traefik::is_ingress_route(resource) {
                Some(crate::traefik::add_routing)
            } else {
                None
            };
            // Their rows read the limits and the allocatable.
            let limited = name.is_none()
                && resource.group.is_empty()
                && matches!(resource.kind.as_str(), "Pod" | "Node");
            let rows = Arc::new(Mutex::new(Rows {
                cap: events.then_some(self.inner.settings.max_events),
                ..Rows::default()
            }));
            let path = DynamicObject::url_path(resource, namespace.as_deref());
            let query = Query {
                page_size: self.inner.settings.page_size,
                include: if events || limited || cells.is_some() {
                    "Object"
                } else {
                    "Metadata"
                },
                name: name.clone(),
                cells,
            };
            let task = tokio::spawn(run(client, path, query, rows.clone(), retry));
            Watch {
                views: 0,
                leaves: 0,
                rows,
                task: task.abort_handle(),
            }
        });
        watch.views += 1;
        let rows = watch.rows.clone();
        drop(watches);
        Some(Lease {
            manager: self.inner.clone(),
            key,
            rows,
        })
    }

    /// Has the failed watches of `context` try again now rather than when their delay is up.
    pub fn retry(&self, context: &str) {
        self.retry_signal(context).notify_waiters();
    }

    fn retry_signal(&self, context: &str) -> Arc<Notify> {
        self.inner
            .retries
            .lock()
            .unwrap()
            .entry(context.into())
            .or_default()
            .clone()
    }

    /// The watches open now, including the ones lingering after their last view left.
    pub fn open_watches(&self) -> usize {
        self.inner.watches.lock().unwrap().len()
    }

    /// The watches of `context` open now, the rows they hold, and how many of them are down.
    pub fn counts(&self, context: &str) -> WatchCounts {
        let watches = self.inner.watches.lock().unwrap();
        let mut counts = WatchCounts::default();
        for watch in watches
            .iter()
            .filter(|(key, _)| key.context == context)
            .map(|(_, watch)| watch)
        {
            let rows = watch.rows.lock().unwrap();
            counts.watches += 1;
            counts.objects += rows.rows.len();
            counts.down += usize::from(rows.outage.is_some());
        }
        counts
    }
}

/// Runs `build` once for every caller that waits for it, and whichever of them leaves.
fn shared_client(
    build: impl Future<Output = Result<Client, ConnectError>> + Send + 'static,
) -> SharedClient {
    async move {
        tokio::time::timeout(LOGIN_TIMEOUT, build)
            .await
            .unwrap_or_else(|_| {
                Err(ConnectError::Failed {
                    message: format!(
                        "the login did not finish within {} minutes",
                        LOGIN_TIMEOUT.as_secs() / 60
                    ),
                })
            })
    }
    .boxed()
    .shared()
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut watches = self.manager.watches.lock().unwrap();
        // A change of identity stops the watch, and a view may open it again before this one leaves.
        let Some(watch) = watches
            .get_mut(&self.key)
            .filter(|watch| Arc::ptr_eq(&watch.rows, &self.rows))
        else {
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
    // A list may show again soon; the watch of one object costs little to open again.
    if key.name.is_none() {
        let Some(linger) = manager.upgrade().map(|inner| inner.settings.linger) else {
            return;
        };
        tokio::time::sleep(linger).await;
    }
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

    /// Sends `subscriber` the rows so far, `page_size` at a time, then every later update.
    fn join(&mut self, subscriber: mpsc::UnboundedSender<Update>, page_size: usize) {
        if let Some(columns) = &self.columns {
            let mut rows = self.rows.values();
            loop {
                let page = rows.by_ref().take(page_size.max(1)).cloned().collect();
                let remaining = rows.len();
                let _ = subscriber.send(Update::Page(Arc::new(Page {
                    columns: columns.clone(),
                    rows: page,
                    remaining: Some(remaining),
                })));
                if remaining == 0 {
                    break;
                }
            }
        }
        if let Some(outage) = &self.outage {
            let _ = subscriber.send(Update::Failed(outage.clone()));
        }
        self.subscribers.push(subscriber);
    }

    /// Tells `follower` the version of its object, if the watch has it, then every later change.
    fn follow(&mut self, mut follower: Follower) {
        self.followers
            .retain(|follower| !follower.changes.is_closed());
        if let Some(row) = self.rows.values().find(|row| follower.follows(row)) {
            follower.changed(row);
        }
        self.followers.push(follower);
    }

    /// The list ended: an object it did not hold is gone.
    fn listed(&mut self) {
        for follower in self.followers.iter_mut().filter(|follower| !follower.found) {
            follower.deleted();
        }
    }

    /// The user may not list or watch the kind.
    fn refused(&mut self) {
        for follower in self.followers.drain(..) {
            follower.tell(ObjectChange::Unwatched);
        }
    }

    fn fail(&mut self, outage: Outage) {
        self.outage = Some(outage.clone());
        self.send(Update::Failed(outage));
    }

    /// A request reached the cluster, which ends an outage.
    fn reached(&mut self) {
        if self.outage.take().is_some() {
            self.send(Update::Live);
        }
    }

    fn upsert(&mut self, page: &Page) {
        for row in &page.rows {
            self.remove(&row.key);
            if self.cap.is_some() {
                self.by_time
                    .insert((row.last_seen.clone(), row.key.clone()));
            }
            for follower in &mut self.followers {
                if follower.follows(row) {
                    follower.changed(row);
                }
            }
            self.rows.insert(row.key.clone(), row.clone());
        }
    }

    fn remove(&mut self, key: &str) {
        if let Some(row) = self.rows.remove(key)
            && self.cap.is_some()
        {
            self.by_time
                .remove(&(row.last_seen.clone(), row.key.clone()));
        }
    }

    fn clear(&mut self) {
        self.rows.clear();
        self.by_time.clear();
        for follower in &mut self.followers {
            follower.found = false;
        }
    }

    /// Drops the rows that happened first while there are more than the cap, as deleted rows for the views.
    fn evict(&mut self) {
        let Some(cap) = self.cap else {
            return;
        };
        let mut evicted = Vec::new();
        while self.rows.len() > cap {
            let (_, key) = self
                .by_time
                .pop_first()
                .expect("a capped row is in by_time");
            evicted.extend(self.rows.remove(&key));
        }
        if !evicted.is_empty() {
            let page = Page {
                rows: evicted,
                ..Page::default()
            };
            self.send(Update::Event(WatchEvent::Deleted(Arc::new(page))));
        }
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

/// How a watch asks for its rows.
struct Query {
    page_size: u32,
    /// `includeObject`: Metadata, or Object for the rows whose view reads more.
    include: &'static str,
    /// Only the object of this name.
    name: Option<String>,
    /// Sets the cells the rows of a kind get from their object, such as a Certificate's expiry.
    cells: Option<fn(&mut Value)>,
}

impl Query {
    fn uri(&self, path: &str, parameters: &str) -> String {
        let include = self.include;
        let mut uri = format!("{path}?includeObject={include}&{parameters}");
        if let Some(name) = &self.name {
            uri.push_str("&fieldSelector=metadata.name%3D");
            uri.extend(form_urlencoded::byte_serialize(name.as_bytes()));
        }
        uri
    }

    async fn page(&self, client: &Client, uri: &str) -> Result<Table, Error> {
        match self.cells {
            None => client.request(table_request(uri)).await,
            Some(cells) => with_cells(cells, client.request(table_request(uri)).await?),
        }
    }

    async fn events(
        &self,
        client: &Client,
        uri: &str,
    ) -> Result<impl Stream<Item = Result<WatchEvent<Page>, Error>> + use<>, Error> {
        let request = table_request(uri);
        Ok(match self.cells {
            None => client
                .request_events::<Table>(request)
                .await?
                .map(|event| parsed(event?, Ok))
                .left_stream(),
            Some(cells) => client
                .request_events::<Value>(request)
                .await?
                .map(move |event| parsed(event?, |table| with_cells(cells, table)))
                .right_stream(),
        })
    }
}

fn with_cells(cells: fn(&mut Value), mut table: Value) -> Result<Table, Error> {
    cells(&mut table);
    serde_json::from_value(table).map_err(Error::SerdeError)
}

fn parsed<T>(
    event: WatchEvent<T>,
    table: impl Fn(T) -> Result<Table, Error>,
) -> Result<WatchEvent<Page>, Error> {
    Ok(match event {
        WatchEvent::Added(row) => WatchEvent::Added(table(row)?.into()),
        WatchEvent::Modified(row) => WatchEvent::Modified(table(row)?.into()),
        WatchEvent::Deleted(row) => WatchEvent::Deleted(table(row)?.into()),
        WatchEvent::Bookmark(bookmark) => WatchEvent::Bookmark(bookmark),
        WatchEvent::Error(status) => WatchEvent::Error(status),
    })
}

fn now_ms() -> u64 {
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    now.unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}

/// The answer of the cluster, or an error once it has sent nothing for `SILENCE`: a connection that a sleep or a
/// network change cut without a word stays open on this side.
async fn heard<T>(answer: impl Future<Output = Result<T, Error>>) -> Result<T, Error> {
    match tokio::time::timeout(SILENCE, answer).await {
        Ok(answer) => answer,
        Err(_) => Err(Error::ReadEvents(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            format!("the cluster sent nothing for {} s", SILENCE.as_secs()),
        ))),
    }
}

/// Lists once, then watches from the last resourceVersion until aborted. It lists again only when that version
/// expired. After a failure it waits a growing delay, or until `retry` wakes it.
async fn run(
    client: Client,
    path: String,
    query: Query,
    rows: Arc<Mutex<Rows>>,
    retry: Arc<Notify>,
) {
    let mut version: Option<String> = None;
    let mut retry_delay = RETRY_DELAY;
    let mut failures: Option<(u32, u64)> = None;
    loop {
        let result = match version.as_mut() {
            None => list(&client, &path, &query, &rows).await.map(|listed| {
                version = Some(listed);
            }),
            Some(current) => match open_watch(&client, &path, &query, current).await {
                Ok(events) => {
                    rows.lock().unwrap().reached();
                    let opened = tokio::time::Instant::now();
                    let ended = follow(events, current, &rows).await;
                    if opened.elapsed() >= SHORT_WATCH {
                        retry_delay = RETRY_DELAY;
                        failures = None;
                    } else if ended.is_ok() {
                        tokio::time::sleep(SHORT_WATCH).await;
                    }
                    ended
                }
                Err(error) => Err(error),
            },
        };
        match result {
            Ok(()) => {
                retry_delay = RETRY_DELAY;
                failures = None;
            }
            Err(error) if expired(&error) => version = None,
            Err(error) => {
                if matches!(&error, Error::Api(status) if status.is_forbidden()) {
                    rows.lock().unwrap().refused();
                }
                let (attempt, since) = failures.get_or_insert((0, now_ms()));
                *attempt += 1;
                let outage = Outage {
                    error: error.into(),
                    attempt: *attempt,
                    since: *since,
                    retry_at: now_ms() + retry_delay.as_millis() as u64,
                };
                rows.lock().unwrap().fail(outage);
                tokio::select! {
                    _ = tokio::time::sleep(retry_delay) => {}
                    _ = retry.notified() => {}
                }
                retry_delay = (retry_delay * 2).min(MAX_RETRY_DELAY);
            }
        }
    }
}

/// Lists in pages and returns the resourceVersion of the list.
async fn list(
    client: &Client,
    path: &str,
    query: &Query,
    rows: &Mutex<Rows>,
) -> Result<String, Error> {
    let page_size = query.page_size;
    let mut next = String::new();
    let mut first = true;
    loop {
        let uri = query.uri(path, &format!("limit={page_size}&continue={next}"));
        let mut table = heard(query.page(client, &uri)).await?;
        next = std::mem::take(&mut table.metadata.next);
        let version = std::mem::take(&mut table.metadata.resource_version);
        let page = Page::from(table);
        let mut rows = rows.lock().unwrap();
        if first {
            rows.reached();
            if rows.columns.is_some() {
                rows.clear();
                rows.send(Update::Relisted);
            }
        }
        rows.upsert(&page);
        if first {
            rows.columns = Some(page.columns.clone());
            first = false;
        }
        rows.send(Update::Page(Arc::new(page)));
        rows.evict();
        if next.is_empty() {
            rows.listed();
            return Ok(version);
        }
    }
}

async fn open_watch(
    client: &Client,
    path: &str,
    query: &Query,
    version: &str,
) -> Result<impl Stream<Item = Result<WatchEvent<Page>, Error>> + use<>, Error> {
    let uri = query.uri(
        path,
        &format!("watch=true&allowWatchBookmarks=true&timeoutSeconds={WATCH_TIMEOUT_SECONDS}&resourceVersion={version}"),
    );
    heard(query.events(client, &uri)).await
}

/// Applies the events of a watch and keeps `version` at the last event or bookmark. It returns when the stream ends:
/// the server timeout or a closed connection, which the caller resumes from `version`.
async fn follow(
    events: impl Stream<Item = Result<WatchEvent<Page>, Error>>,
    version: &mut String,
    rows: &Mutex<Rows>,
) -> Result<(), Error> {
    let mut events = std::pin::pin!(events);
    while let Some(event) = heard(events.try_next()).await? {
        // One lock per event, so a view that joins meanwhile sees the rows either before or after it.
        let mut rows = rows.lock().unwrap();
        let event = match event {
            WatchEvent::Bookmark(bookmark) => {
                *version = bookmark.metadata.resource_version;
                continue;
            }
            WatchEvent::Error(status) => return Err(Error::Api(status)),
            WatchEvent::Added(page) => {
                rows.upsert(&page);
                WatchEvent::Added(Arc::new(page))
            }
            WatchEvent::Modified(page) => {
                rows.upsert(&page);
                WatchEvent::Modified(Arc::new(page))
            }
            WatchEvent::Deleted(page) => {
                for row in &page.rows {
                    rows.remove(&row.key);
                    for follower in &mut rows.followers {
                        if follower.follows(row) {
                            follower.deleted();
                        }
                    }
                }
                WatchEvent::Deleted(Arc::new(page))
            }
        };
        if let WatchEvent::Added(page) | WatchEvent::Modified(page) | WatchEvent::Deleted(page) =
            &event
            && let Some(row) = page.rows.first()
            && !row.resource_version.is_empty()
        {
            version.clone_from(&row.resource_version);
        }
        rows.send(Update::Event(event));
        rows.evict();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A page of rows given as the server sends them.
    fn page(rows: impl IntoIterator<Item = Value>) -> Page {
        let rows: Vec<_> = rows.into_iter().collect();
        let table: Table = serde_json::from_value(json!({ "rows": rows })).unwrap();
        table.into()
    }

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

    fn lab() -> WatchManager {
        let kubeconfig = Kubeconfig::from_yaml(
            r#"
clusters: [{ name: lab, cluster: { server: "https://127.0.0.1:1" } }]
contexts: [{ name: lab, context: { cluster: lab, user: admin } }]
users: [{ name: admin, user: { token: secret } }]
"#,
        )
        .unwrap();
        WatchManager::new(kubeconfig, HashMap::new(), WatchSettings::default())
    }

    /// A manager whose `lab` user logs in with a plugin that runs `script`, and the file that gets a line per run.
    #[cfg(unix)]
    fn with_login_plugin(name: &str, script: &str) -> (WatchManager, std::path::PathBuf) {
        let runs =
            std::env::temp_dir().join(format!("binnacle-login-{name}-{}", std::process::id()));
        let _ = std::fs::remove_file(&runs);
        let kubeconfig = serde_json::from_value(json!({
            "clusters": [{ "name": "lab", "cluster": { "server": "https://127.0.0.1:1" } }],
            "contexts": [{ "name": "lab", "context": { "cluster": "lab", "user": "sso" } }],
            "users": [{ "name": "sso", "user": { "exec": {
                "apiVersion": "client.authentication.k8s.io/v1",
                "command": "sh",
                "args": ["-c", format!("echo run >> \"$RUNS\"; sleep 0.3; {script}")],
                "env": [{ "name": "RUNS", "value": runs }],
            } } }],
        }))
        .unwrap();
        let manager = WatchManager::new(kubeconfig, HashMap::new(), WatchSettings::default());
        (manager, runs)
    }

    #[cfg(unix)]
    fn count_runs(runs: &std::path::Path) -> usize {
        std::fs::read_to_string(runs).unwrap().lines().count()
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn logs_in_once_for_the_requests_that_wait_for_the_same_client() {
        let (manager, runs) = with_login_plugin(
            "once",
            r#"echo '{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","status":{"token":"t"}}'"#,
        );
        // The first caller leaves while the others wait for the login it started.
        let left = tokio::time::timeout(Duration::from_millis(50), manager.client("lab")).await;
        assert!(left.is_err());

        let clients = futures::future::join_all((0..6).map(|_| manager.client("lab"))).await;
        manager.client("lab").await.unwrap();
        assert!(clients.iter().all(Result::is_ok));
        let shared = count_runs(&runs);

        // kube runs the plugin several times for one client.
        manager.forget_client("lab");
        manager.client("lab").await.unwrap();
        assert_eq!(count_runs(&runs), 2 * shared);
        std::fs::remove_file(&runs).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn tells_every_waiting_request_why_the_login_failed_then_logs_in_again() {
        let (manager, runs) = with_login_plugin("fails", "echo expired >&2; exit 1");

        let clients = futures::future::join_all((0..3).map(|_| manager.client("lab"))).await;
        let expired = ConnectError::Login {
            message: "expired".into(),
        };
        assert!(
            clients
                .iter()
                .all(|client| client.as_ref().err() == Some(&expired))
        );
        assert_eq!(count_runs(&runs), 1);

        assert!(manager.client("lab").await.is_err());
        assert_eq!(count_runs(&runs), 2);
        std::fs::remove_file(&runs).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn logs_in_again_for_the_identity_chosen_during_a_login() {
        let (manager, runs) = with_login_plugin(
            "identity",
            r#"echo '{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","status":{"token":"t"}}'"#,
        );
        let (old, current) = tokio::join!(manager.epoch_client("lab"), async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            // As `impersonate` changes it, without the review that needs a cluster.
            manager
                .inner
                .impersonations
                .lock()
                .unwrap()
                .insert("lab".into(), (1, None));
            manager.epoch_client("lab").await
        });

        assert_eq!((old.unwrap().0, current.unwrap().0), (0, 1));
        let both = count_runs(&runs);
        assert_eq!(manager.epoch_client("lab").await.unwrap().0, 1);
        assert_eq!(count_runs(&runs), both);

        manager.forget_client("lab");
        manager.client("lab").await.unwrap();
        assert_eq!(2 * count_runs(&runs), 3 * both);
        std::fs::remove_file(&runs).unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn gives_up_on_a_login_that_never_ends() {
        let client = shared_client(std::future::pending());
        let (one, other) = tokio::join!(client.clone(), client);
        assert!(one.is_err() && other.is_err());
    }

    #[tokio::test]
    async fn drops_the_client_of_a_context_whose_target_changed_in_the_kubeconfig() {
        let kubeconfig = |lab: &str| {
            Kubeconfig::from_yaml(&format!(
                r#"
clusters:
  - {{ name: lab, cluster: {{ server: "{lab}" }} }}
  - {{ name: prod, cluster: {{ server: "https://127.0.0.1:2" }} }}
contexts:
  - {{ name: lab, context: {{ cluster: lab, user: admin }} }}
  - {{ name: prod, context: {{ cluster: prod, user: admin }} }}
users: [{{ name: admin, user: {{ token: secret }} }}]
"#
            ))
            .unwrap()
        };
        let manager = WatchManager::new(
            kubeconfig("https://127.0.0.1:1"),
            HashMap::new(),
            WatchSettings::default(),
        );
        manager.client("lab").await.unwrap();
        manager.client("prod").await.unwrap();

        manager.set_kubeconfig(kubeconfig("https://127.0.0.1:3"));

        let clients = manager.inner.clients.lock().unwrap();
        assert_eq!(clients.keys().collect::<Vec<_>>(), ["prod"]);
    }

    #[tokio::test]
    async fn drops_an_identity_answered_as_the_identity_the_user_left() {
        let manager = lab();
        let asked = Mutex::new(0);

        let (answer, impersonation) = manager
            .ask_as_current("lab", |_| async {
                *asked.lock().unwrap() += 1;
                if *asked.lock().unwrap() == 1 {
                    // The user changes the identity while the first lookup is on its way.
                    manager.impersonate("lab", None).await.unwrap();
                    return "admin";
                }
                "jane"
            })
            .await
            .unwrap();

        assert_eq!(answer, "jane");
        assert_eq!(impersonation, None);
        assert_eq!(*asked.lock().unwrap(), 2);
    }

    #[tokio::test]
    async fn fails_instead_of_asking_forever_when_the_epoch_does_not_grow() {
        let manager = lab();
        let asked = Mutex::new(0u64);

        // A broken identity change that moves the epoch back and forth, which `impersonate` never does.
        let answer = tokio::time::timeout(
            Duration::from_secs(5),
            manager.ask_as_current("lab", |_| async {
                let mut asked = asked.lock().unwrap();
                *asked += 1;
                manager
                    .inner
                    .impersonations
                    .lock()
                    .unwrap()
                    .insert("lab".into(), (*asked % 2, None));
            }),
        )
        .await
        .expect("asks forever");

        assert!(answer.is_err());
        assert_eq!(*asked.lock().unwrap(), 2);
    }

    #[tokio::test]
    async fn keeps_no_kinds_discovered_as_the_identity_the_user_left() {
        let manager = lab();
        let asked = Mutex::new(0);
        let pods = Kind {
            resource: ApiResource::erase::<k8s_openapi::api::core::v1::Pod>(&()),
            namespaced: true,
        };

        let kinds = manager
            .kinds_from("lab", |_| async {
                *asked.lock().unwrap() += 1;
                if *asked.lock().unwrap() == 1 {
                    // The user changes the identity while the first discovery is on its way.
                    manager.impersonate("lab", None).await?;
                    return Ok(Arc::new(Vec::new()));
                }
                Ok(Arc::new(vec![pods.clone()]))
            })
            .await
            .unwrap();

        assert_eq!(kinds.len(), 1);
        let (epoch, _, kept) = manager.inner.kinds.lock().unwrap()["lab"].clone();
        assert_eq!((epoch, kept.len()), (1, 1));

        // A discovery kept before a change of identity is not served after it.
        manager.impersonate("lab", None).await.unwrap();
        let kinds = manager
            .kinds_from("lab", |_| async { Ok(Arc::new(Vec::new())) })
            .await
            .unwrap();
        assert!(kinds.is_empty());
    }

    #[tokio::test]
    async fn opens_no_watch_with_a_client_of_the_identity_the_user_left() {
        let kubeconfig = Kubeconfig::from_yaml(
            r#"
clusters: [{ name: lab, cluster: { server: "https://127.0.0.1:1" } }]
contexts: [{ name: lab, context: { cluster: lab, user: admin } }]
users: [{ name: admin, user: { token: secret } }]
"#,
        )
        .unwrap();
        let manager = WatchManager::new(kubeconfig, HashMap::new(), WatchSettings::default());
        let pods = ApiResource::erase::<k8s_openapi::api::core::v1::Pod>(&());
        let (old_epoch, old_client) = manager.epoch_client("lab").await.unwrap();

        manager.impersonate("lab", None).await.unwrap();

        assert!(
            manager
                .join("lab", &pods, None, old_epoch, old_client)
                .is_none()
        );
        assert_eq!(manager.open_watches(), 0);
        let (epoch, client) = manager.epoch_client("lab").await.unwrap();
        assert_eq!(epoch, old_epoch + 1);
        assert!(manager.join("lab", &pods, None, epoch, client).is_some());
        assert_eq!(manager.open_watches(), 1);
    }

    #[tokio::test]
    async fn a_view_of_a_stopped_watch_leaves_the_watch_opened_again_alone() {
        let manager = WatchManager::new(
            Kubeconfig::default(),
            HashMap::new(),
            WatchSettings::default(),
        );
        let key = Key {
            context: "lab".into(),
            resource: ApiResource::erase::<k8s_openapi::api::core::v1::Pod>(&()),
            namespace: None,
            name: None,
        };
        let watch = || Watch {
            views: 1,
            leaves: 0,
            rows: Default::default(),
            task: tokio::spawn(async {}).abort_handle(),
        };
        let stopped = watch();
        let old = Lease {
            manager: manager.inner.clone(),
            key: key.clone(),
            rows: stopped.rows.clone(),
        };
        manager
            .inner
            .watches
            .lock()
            .unwrap()
            .insert(key.clone(), watch());

        drop(old);

        assert_eq!(manager.inner.watches.lock().unwrap()[&key].views, 1);
    }

    #[tokio::test]
    async fn counts_the_watches_of_one_context_with_their_rows_and_outages() {
        let manager = WatchManager::new(
            Kubeconfig::default(),
            HashMap::new(),
            WatchSettings::default(),
        );
        let watch = |context: &str, kind: &str, uids: &[&str], down: bool| {
            let mut rows = Rows::default();
            rows.upsert(&page(
                uids.iter()
                    .map(|uid| json!({ "object": { "metadata": { "uid": uid } } })),
            ));
            rows.outage = down.then(|| Outage {
                error: ConnectError::Failed {
                    message: "refused".into(),
                },
                attempt: 1,
                since: 0,
                retry_at: 0,
            });
            let key = Key {
                context: context.into(),
                resource: ApiResource::erase::<k8s_openapi::api::core::v1::Pod>(&()),
                namespace: Some(kind.into()),
                name: None,
            };
            let watch = Watch {
                views: 1,
                leaves: 0,
                rows: Arc::new(Mutex::new(rows)),
                task: tokio::spawn(async {}).abort_handle(),
            };
            manager.inner.watches.lock().unwrap().insert(key, watch);
        };
        watch("lab", "a", &["1", "2", "3"], false);
        watch("lab", "b", &["4"], true);
        watch("prod", "a", &["5", "6"], false);

        assert_eq!(
            manager.counts("lab"),
            WatchCounts {
                watches: 2,
                objects: 4,
                down: 1
            }
        );
        assert_eq!(manager.counts("none"), WatchCounts::default());
    }

    #[test]
    fn gives_a_joining_view_the_rows_so_far_in_pages() {
        let joined = |uids: &[&str]| {
            let mut rows = Rows {
                columns: Some(Vec::new()),
                ..Rows::default()
            };
            rows.upsert(&page(
                uids.iter()
                    .map(|uid| json!({ "object": { "metadata": { "uid": uid } } })),
            ));
            let (sender, mut updates) = mpsc::unbounded_channel();
            rows.join(sender, 2);
            rows.send(Update::Relisted);
            let mut pages = Vec::new();
            while let Ok(Update::Page(page)) = updates.try_recv() {
                pages.push((page.rows.len(), page.remaining.unwrap()));
            }
            pages
        };
        assert_eq!(joined(&["a", "b", "c", "d", "e"]), [(2, 3), (2, 1), (1, 0)]);
        assert_eq!(joined(&["a", "b"]), [(2, 0)]);
        assert_eq!(joined(&[]), [(0, 0)]);
    }

    #[test]
    fn keeps_the_events_that_happened_last_and_deletes_the_others_from_the_views() {
        let (sender, mut updates) = mpsc::unbounded_channel();
        let mut rows = Rows {
            cap: Some(2),
            subscribers: vec![sender],
            ..Rows::default()
        };
        let event = |uid: &str, last: &str| json!({ "object": { "metadata": { "uid": uid }, "involvedObject": {}, "lastTimestamp": last } });
        rows.upsert(&page([
            event("b", "2026-01-02T00:00:00Z"),
            event("a", "2026-01-01T00:00:00Z"),
            event("c", "2026-01-03T00:00:00Z"),
        ]));
        rows.evict();
        // A repeat makes the oldest event the newest one.
        rows.upsert(&page([event("b", "2026-01-05T00:00:00Z")]));
        rows.upsert(&page([event("d", "2026-01-04T00:00:00Z")]));
        rows.evict();

        let mut kept: Vec<_> = rows.rows.keys().map(|key| &**key).collect();
        kept.sort();
        assert_eq!((kept, rows.by_time.len()), (vec!["b", "d"], 2));
        let deleted: Vec<_> = std::iter::from_fn(|| updates.try_recv().ok())
            .flat_map(|update| match update {
                Update::Event(WatchEvent::Deleted(page)) => page
                    .rows
                    .iter()
                    .map(|row| row.key.to_string())
                    .collect::<Vec<_>>(),
                other => panic!("expected deleted rows, got {other:?}"),
            })
            .collect();
        assert_eq!(deleted, ["a", "c"]);
    }

    /// What the fake cluster of `watched` does with a watch request.
    #[derive(Clone, Copy, PartialEq)]
    enum Answer {
        /// Never answers the request.
        Nothing,
        /// Opens the watch, then sends nothing and keeps it open.
        Silence,
        /// Opens the watch and closes it at once.
        End,
        /// Opens the watch and sends a line that is no event.
        Garbage,
    }

    /// Runs a watch for `lasting` on the paused clock, and returns its outages and Live updates, and the seconds since
    /// the start of each watch request.
    async fn watched(answer: Answer, lasting: Duration) -> (Vec<Update>, Vec<u64>) {
        use http_body_util::BodyExt;
        use kube::client::Body;

        let start = tokio::time::Instant::now();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let record = asked.clone();
        let service = tower::service_fn(move |request: http::Request<Body>| {
            let watching = request.uri().query().unwrap().contains("watch=true");
            if watching {
                record.lock().unwrap().push(start.elapsed().as_secs());
            }
            async move {
                if watching && answer == Answer::Nothing {
                    std::future::pending::<()>().await;
                }
                let body = match (watching, answer) {
                    (false, _) => json!({
                        "metadata": { "resourceVersion": "1" }, "columnDefinitions": [], "rows": []
                    })
                    .to_string(),
                    (true, Answer::Garbage) => "no event\n".into(),
                    (true, _) => String::new(),
                };
                let body = Body::from(body.into_bytes()).with_trailers(async move {
                    if watching && answer == Answer::Silence {
                        std::future::pending::<()>().await;
                    }
                    None
                });
                Ok::<_, Error>(http::Response::new(body))
            }
        });
        let (sender, mut updates) = mpsc::unbounded_channel();
        let rows = Arc::new(Mutex::new(Rows {
            subscribers: vec![sender],
            ..Rows::default()
        }));
        let query = Query {
            page_size: 500,
            include: "Metadata",
            name: None,
            cells: None,
        };
        let running = run(
            Client::new(service, "default"),
            "/api/v1/pods".into(),
            query,
            rows,
            Default::default(),
        );
        let _ = tokio::time::timeout(lasting, running).await;
        let notices = std::iter::from_fn(|| updates.try_recv().ok())
            .filter(|update| matches!(update, Update::Failed(_) | Update::Live))
            .collect();
        let asked = asked.lock().unwrap().clone();
        (notices, asked)
    }

    #[tokio::test(start_paused = true)]
    async fn reports_a_watch_that_receives_nothing_for_300_s_then_resumes_it() {
        for answer in [Answer::Silence, Answer::Nothing] {
            let (notices, asked) = watched(answer, Duration::from_secs(302)).await;

            assert_eq!(asked, [0, 301]);
            let Some(Update::Failed(outage)) = notices.first() else {
                panic!("expected an outage, got {notices:?}");
            };
            assert_eq!(outage.attempt, 1);
            let ConnectError::Failed { message } = &outage.error else {
                panic!("{outage:?}");
            };
            assert!(message.contains("nothing for 300 s"), "{message}");
            let live = matches!(notices.get(1), Some(Update::Live));
            assert_eq!(live, answer == Answer::Silence, "{notices:?}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn counts_no_failure_from_before_a_watch_that_lasted() {
        let (notices, _) = watched(Answer::Silence, Duration::from_secs(700)).await;

        let attempts: Vec<_> = notices
            .iter()
            .filter_map(|update| match update {
                Update::Failed(outage) => Some(outage.attempt),
                _ => None,
            })
            .collect();
        assert_eq!(attempts, [1, 1]);
    }

    #[tokio::test(start_paused = true)]
    async fn waits_before_it_resumes_a_watch_that_ended_at_once() {
        let (notices, asked) = watched(Answer::End, Duration::from_millis(3500)).await;

        assert_eq!(asked, [0, 1, 2, 3]);
        assert!(notices.is_empty(), "{notices:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn waits_longer_each_time_a_watch_breaks_at_once() {
        let (notices, asked) = watched(Answer::Garbage, Duration::from_millis(7500)).await;

        assert_eq!(asked, [0, 1, 3, 7]);
        assert!(
            matches!(notices.first(), Some(Update::Failed(_))),
            "{notices:?}"
        );
    }

    /// A cluster whose pod lists hold `pods`, each with its version, and whose watches send the events `send` gives
    /// them; it refuses every request when `refused`.
    struct FakeCluster {
        pods: Mutex<Vec<(&'static str, &'static str)>>,
        watches: Mutex<Vec<(String, mpsc::UnboundedSender<Value>)>>,
        asked: Mutex<Vec<String>>,
        refused: bool,
    }

    fn pod_row((name, version): (&str, &str)) -> Value {
        json!({ "cells": [name], "object": { "metadata": {
            "uid": name, "namespace": "shop", "name": name, "resourceVersion": version,
        } } })
    }

    impl FakeCluster {
        fn new(pods: &[(&'static str, &'static str)], refused: bool) -> Arc<Self> {
            Arc::new(Self {
                pods: Mutex::new(pods.to_vec()),
                watches: Default::default(),
                asked: Default::default(),
                refused,
            })
        }

        /// A manager whose `lab` context is this cluster, served on a port of this computer.
        async fn manager(self: &Arc<Self>) -> WatchManager {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let server = format!("http://{}", listener.local_addr().unwrap());
            let cluster = self.clone();
            tokio::spawn(async move {
                loop {
                    let (stream, _) = listener.accept().await.unwrap();
                    tokio::spawn(cluster.clone().answer(stream));
                }
            });
            let kubeconfig = serde_json::from_value(json!({
                "clusters": [{ "name": "lab", "cluster": { "server": server } }],
                "contexts": [{ "name": "lab", "context": { "cluster": "lab", "user": "admin" } }],
                "users": [{ "name": "admin", "user": { "token": "secret" } }],
            }));
            WatchManager::new(
                kubeconfig.unwrap(),
                HashMap::new(),
                WatchSettings::default(),
            )
        }

        /// Answers one request; the end of the connection ends the body.
        async fn answer(self: Arc<Self>, mut stream: tokio::net::TcpStream) {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(stream.read_u8().await.unwrap());
            }
            let request = String::from_utf8(request).unwrap();
            let uri = request.split(' ').nth(1).unwrap().to_owned();
            self.asked.lock().unwrap().push(uri.clone());
            let status = if self.refused {
                "403 Forbidden"
            } else {
                "200 OK"
            };
            let head = format!("HTTP/1.1 {status}\r\nconnection: close\r\n\r\n");
            stream.write_all(head.as_bytes()).await.unwrap();
            if self.refused {
                let status = json!({ "status": "Failure", "message": "", "reason": "Forbidden", "code": 403 });
                stream
                    .write_all(status.to_string().as_bytes())
                    .await
                    .unwrap();
            } else if uri.contains("watch=true") {
                let (sender, mut events) = mpsc::unbounded_channel::<Value>();
                self.watches.lock().unwrap().push((uri, sender));
                while let Some(event) = events.recv().await {
                    if stream
                        .write_all(format!("{event}\n").as_bytes())
                        .await
                        .is_err()
                    {
                        return;
                    }
                }
            } else {
                let name = uri.split("metadata.name%3D").nth(1);
                let rows: Vec<_> = (self.pods.lock().unwrap().iter())
                    .filter(|(pod, _)| name.is_none_or(|name| name == *pod))
                    .map(|pod| pod_row(*pod))
                    .collect();
                let page = json!({ "metadata": { "resourceVersion": "9" }, "columnDefinitions": [], "rows": rows });
                stream.write_all(page.to_string().as_bytes()).await.unwrap();
            }
        }

        /// Sends an event to the open watches that select the pod.
        fn send(&self, kind: &str, pod: (&str, &str)) {
            for (uri, watch) in self.watches.lock().unwrap().iter() {
                if !uri.contains("fieldSelector") || uri.ends_with(&format!("%3D{}", pod.0)) {
                    let _ =
                        watch.send(json!({ "type": kind, "object": { "rows": [pod_row(pod)] } }));
                }
            }
        }

        async fn watched(&self, watches: usize) {
            while self.watches.lock().unwrap().len() < watches {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }
    }

    fn pods() -> Kind {
        Kind {
            resource: ApiResource::erase::<k8s_openapi::api::core::v1::Pod>(&()),
            namespaced: true,
        }
    }

    /// Follows the pod `name`, until the task is aborted.
    fn follow_pod(
        manager: &WatchManager,
        name: &'static str,
    ) -> (
        mpsc::UnboundedReceiver<ObjectChange>,
        tokio::task::JoinHandle<()>,
    ) {
        let (sender, changes) = mpsc::unbounded_channel();
        let manager = manager.clone();
        let task = tokio::spawn(async move {
            manager
                .follow_object("lab", &pods(), "shop", name, |change| {
                    let _ = sender.send(change);
                })
                .await
        });
        (changes, task)
    }

    fn changed(version: &str) -> Option<ObjectChange> {
        Some(ObjectChange::Changed(version.into()))
    }

    #[tokio::test]
    async fn follows_an_object_with_a_watch_of_its_own_that_stops_with_it() {
        let cluster = FakeCluster::new(&[("web", "1"), ("db", "2")], false);
        let manager = cluster.manager().await;
        let (mut changes, task) = follow_pod(&manager, "web");

        assert_eq!(changes.recv().await, changed("1"));
        cluster.watched(1).await;
        cluster.send("MODIFIED", ("web", "10"));
        assert_eq!(changes.recv().await, changed("10"));
        cluster.send("DELETED", ("web", "11"));
        assert_eq!(changes.recv().await, Some(ObjectChange::Deleted));
        let asked = cluster.asked.lock().unwrap().clone();
        assert!(
            asked
                .iter()
                .all(|uri| uri.contains("/namespaces/shop/pods?")
                    && uri.contains("fieldSelector=metadata.name%3Dweb")),
            "{asked:?}"
        );

        task.abort();
        while manager.open_watches() > 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    #[tokio::test]
    async fn follows_an_object_on_the_open_watch_of_its_kind_then_alone_once_that_one_stops() {
        let cluster = FakeCluster::new(&[("web", "1"), ("db", "2")], false);
        let manager = cluster.manager().await;
        let mut list = manager
            .subscribe("lab", &pods().resource, None)
            .await
            .unwrap();
        assert!(matches!(list.updates.recv().await, Some(Update::Page(_))));
        cluster.watched(1).await;

        let (mut changes, _task) = follow_pod(&manager, "web");
        assert_eq!(changes.recv().await, changed("1"));
        cluster.send("MODIFIED", ("db", "10"));
        cluster.send("MODIFIED", ("web", "11"));
        assert_eq!(changes.recv().await, changed("11"));
        assert_eq!(manager.open_watches(), 1);

        // As once the list closed and its linger time is over.
        *cluster.pods.lock().unwrap() = vec![("web", "12")];
        manager
            .inner
            .watches
            .lock()
            .unwrap()
            .drain()
            .for_each(|(_, watch)| watch.task.abort());
        drop(list);
        assert_eq!(changes.recv().await, changed("12"));
        cluster.watched(2).await;
        assert!(
            cluster.watches.lock().unwrap()[1]
                .0
                .contains("fieldSelector")
        );
    }

    #[tokio::test]
    async fn sets_the_cells_of_a_kind_in_its_list_and_its_events() {
        let cluster = FakeCluster::new(&[("web", "1")], false);
        let manager = cluster.manager().await;
        let certificates = crate::certmanager::resource("Certificate", "certificates");
        let mut list = manager.subscribe("lab", &certificates, None).await.unwrap();
        cluster.watched(1).await;
        cluster.send("MODIFIED", ("web", "2"));

        // The name, then when the Certificate expires and renews.
        let cells = ["web".into(), Value::Null, Value::Null];
        let Some(Update::Page(page)) = list.updates.recv().await else {
            panic!("expected a page");
        };
        assert_eq!(page.rows[0].cells, cells);
        let Some(Update::Event(WatchEvent::Modified(page))) = list.updates.recv().await else {
            panic!("expected an event");
        };
        assert_eq!(page.rows[0].cells, cells);
    }

    #[tokio::test]
    async fn tells_the_follower_of_an_object_it_may_not_watch_once_and_stops_asking() {
        let cluster = FakeCluster::new(&[], true);
        let manager = cluster.manager().await;
        let (mut changes, task) = follow_pod(&manager, "web");

        assert_eq!(changes.recv().await, Some(ObjectChange::Unwatched));
        task.await.unwrap();
        assert_eq!(changes.recv().await, None);
        assert_eq!(cluster.asked.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_list_that_ends_without_a_followed_object_says_it_was_deleted() {
        let mut rows = Rows::default();
        rows.upsert(&page([("web", "1"), ("db", "2")].map(pod_row)));
        let follow = |rows: &mut Rows, name: &str| {
            let (changes, received) = mpsc::unbounded_channel();
            rows.follow(Follower {
                namespace: "shop".into(),
                name: name.into(),
                changes,
                found: false,
            });
            received
        };
        let (mut web, mut db) = (follow(&mut rows, "web"), follow(&mut rows, "db"));

        rows.clear();
        rows.upsert(&page([pod_row(("db", "3"))]));
        rows.listed();

        assert_eq!(web.try_recv().ok(), changed("1"));
        assert_eq!(web.try_recv().ok(), Some(ObjectChange::Deleted));
        assert_eq!(db.try_recv().ok(), changed("2"));
        assert_eq!(db.try_recv().ok(), changed("3"));
        assert!(db.try_recv().is_err());

        drop(web);
        let _again = follow(&mut rows, "db");
        assert_eq!(rows.followers.len(), 2);
    }
}
