//! Rows of one list view, kept in Rust so the webview only receives the window it shows.
//! Input is Table JSON as the API server sends it (`as=Table`, `includeObject=Metadata`, or `Object` for events).
use std::borrow::Borrow;
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt;
use std::ops::Deref;
use std::sync::Arc;

use jiff::Timestamp;
use kube::core::WatchEvent;
use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use crate::Update;
use crate::health::{Dates, Health, Status, Write, evaluate, needs_dates};
use crate::list_metrics::{Amount, Limits, Quantities, Scope, Usage};
use crate::provenance::{self, Facts, OwnerRef, Rule};

/// A list page or a watch event with the parsed rows, which the watch and all of its views share.
#[derive(Debug, Default)]
pub struct Page {
    /// Empty in the watch events after the first one.
    pub columns: Vec<Column>,
    pub rows: Vec<Arc<RowData>>,
    /// The rows of the list still to come, as the server estimates them.
    pub(crate) remaining: Option<usize>,
}

impl From<Table> for Page {
    fn from(table: Table) -> Self {
        Self {
            columns: table.column_definitions,
            rows: table
                .rows
                .into_iter()
                .map(|row| Arc::new(row.into()))
                .collect(),
            remaining: table
                .metadata
                .remaining_item_count
                .map(|rows| rows as usize),
        }
    }
}

impl From<Table> for Arc<Page> {
    fn from(table: Table) -> Self {
        Arc::new(table.into())
    }
}

/// A list page or a watch event as the API server sends it. Deserializing into it skips the fields managedFields list
/// and the rest of the metadata without allocating them.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Table {
    pub metadata: ListMeta,
    /// Watch events after the first one send `null`.
    #[serde(deserialize_with = "nullable")]
    column_definitions: Vec<Column>,
    #[serde(deserialize_with = "nullable")]
    rows: Vec<TableRow>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ListMeta {
    pub resource_version: String,
    #[serde(rename = "continue")]
    pub next: String,
    pub remaining_item_count: Option<u64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
struct TableRow {
    #[serde(deserialize_with = "nullable")]
    cells: Vec<Value>,
    /// Null with `includeObject=None`.
    #[serde(deserialize_with = "nullable")]
    object: RowObject,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct RowObject {
    metadata: RowMeta,
    /// The fields of a core event, whose watch sends the whole object.
    involved_object: Option<Involved>,
    #[serde(deserialize_with = "nullable")]
    series: Series,
    last_timestamp: Option<String>,
    event_time: Option<String>,
    /// Pods: the limits of the containers; nodes: the allocatable.
    #[serde(deserialize_with = "nullable")]
    spec: RowSpec,
    #[serde(deserialize_with = "nullable")]
    status: RowStatus,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
struct RowSpec {
    #[serde(deserialize_with = "nullable")]
    containers: Vec<RowContainer>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
struct RowContainer {
    #[serde(deserialize_with = "nullable")]
    resources: RowResources,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
struct RowResources {
    #[serde(deserialize_with = "nullable")]
    limits: Quantities,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
struct RowStatus {
    allocatable: Option<Quantities>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Series {
    last_observed_time: String,
}

/// The object an event is about, as its `involvedObject` names it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Involved {
    pub api_version: String,
    pub kind: String,
    /// Empty for a cluster-scoped object.
    pub namespace: String,
    pub name: String,
}

impl RowObject {
    /// When an event last happened: events of the newer API carry their repeats in `series`, and an event with no
    /// time at all counts from its creation.
    fn last_seen(&self) -> &str {
        [
            Some(self.series.last_observed_time.as_str()),
            self.last_timestamp.as_deref(),
            self.event_time.as_deref(),
        ]
        .into_iter()
        .flatten()
        .find(|time| !time.is_empty())
        .unwrap_or(&self.metadata.creation_timestamp)
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct RowMeta {
    name: String,
    namespace: String,
    uid: String,
    resource_version: String,
    creation_timestamp: String,
    #[serde(deserialize_with = "pairs")]
    labels: Vec<(String, String)>,
    #[serde(deserialize_with = "pairs")]
    annotations: Vec<(String, String)>,
    #[serde(deserialize_with = "nullable")]
    owner_references: Vec<OwnerRef>,
    #[serde(deserialize_with = "nullable")]
    managed_fields: Vec<Write>,
}

impl RowMeta {
    fn dates(&self) -> Dates {
        Dates::new(&self.creation_timestamp, &self.managed_fields)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Column {
    pub name: String,
    /// The OpenAPI type of the cells: number, integer, date, string or boolean.
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub format: String,
    /// 0 for the columns `kubectl get` shows, higher for the `-o wide` ones.
    #[serde(default)]
    pub priority: i64,
}

/// What the API server sent of a row, the same for every view.
#[derive(Debug, PartialEq, Serialize)]
pub struct RowData {
    /// The uid, or namespace/name when the server sends none.
    pub key: Arc<str>,
    pub namespace: String,
    pub name: String,
    /// creationTimestamp; the server renders the Age cell when it sends the row, so the cell goes stale.
    pub created: String,
    pub cells: Vec<Value>,
    /// Events only: the object the event is about, and when it last happened (RFC 3339).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub involved: Option<Involved>,
    #[serde(rename = "lastSeen", skip_serializing_if = "String::is_empty")]
    pub last_seen: String,
    /// Pods and nodes: what the use compares to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limits: Option<Limits>,
    #[serde(skip)]
    pub(crate) resource_version: String,
    #[serde(skip)]
    dates: Dates,
    #[serde(skip)]
    labels: Vec<(String, String)>,
    /// Read for the provenance, which each view evaluates with its own rules.
    #[serde(skip)]
    annotations: Vec<(String, String)>,
    /// The controller among the owner references, which a grouped list groups by.
    #[serde(skip)]
    owner: Option<OwnerRef>,
}

/// A row of one view.
#[derive(Debug, PartialEq, Serialize)]
pub struct Row {
    #[serde(flatten)]
    data: Arc<RowData>,
    pub health: Health,
    /// The kind of what manages or deployed the object, see `provenance::Provenance::kind`; empty for none.
    #[serde(rename = "managedBy")]
    pub managed_by: String,
    /// Pods and nodes: the CPU and memory use, None without metrics.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<Amount>,
    #[serde(skip)]
    rev: u64,
}

impl Deref for Row {
    type Target = RowData;

    fn deref(&self) -> &RowData {
        &self.data
    }
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Sort {
    pub column: String,
    #[serde(default)]
    pub descending: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Filter {
    /// The filter box, see `parse_filter`.
    pub text: String,
    /// Empty means every namespace.
    pub namespaces: Vec<String>,
    /// The cell of this column equals one of the values, e.g. a Status column.
    pub column: Option<ColumnFilter>,
    /// Only the unhealthy rows, see `health::evaluate`.
    pub problems: bool,
    /// Leaves out the pods that ran to completion, which `Window::hidden` counts.
    pub hide_completed: bool,
    /// Only the rows whose Managed by is this kind; empty for the rows with none.
    pub managed_by: Option<String>,
    /// Only the rows of this health, see `health::evaluate`.
    pub status: Option<Status>,
}

/// Shows the rows under one entry per owner: the rows of a controller, or a namespace's rows without one.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Grouping {
    /// The keys of the groups whose rows show under them.
    pub expanded: Vec<String>,
}

/// The summary of the rows of one owner.
#[derive(Debug, PartialEq, Serialize)]
pub struct Group<'a> {
    /// `namespace/Kind/name`, or `namespace//` for the rows without an owner.
    pub key: String,
    pub namespace: &'a str,
    /// Empty for the rows without an owner.
    pub kind: &'a str,
    pub name: &'a str,
    pub rows: usize,
    pub problems: usize,
    pub statuses: BTreeMap<Status, usize>,
    pub expanded: bool,
    /// The latest rev of its rows, which changes with every change to one of them but a removal.
    #[serde(skip)]
    rev: u64,
}

/// One line of a list: a row, or the summary of a group.
#[derive(Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Entry<'a> {
    Row(&'a Row),
    Group { group: Group<'a> },
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct ColumnFilter {
    pub name: String,
    pub values: Vec<String>,
}

/// What the webview receives: the entries of the requested window and the counts.
/// On updates, `columns` and `rows` are left out when they have not changed.
/// It borrows the rows, so serializing it does not copy them first.
#[derive(Debug, PartialEq, Serialize)]
pub struct Window<'a> {
    /// The entries of the list: the rows that pass the filter, or grouped, the groups and the rows of the expanded ones.
    pub total: usize,
    pub offset: usize,
    /// The rows that pass the filter.
    pub count: usize,
    /// Every row, before the filter.
    pub all: usize,
    /// The completed pods the filter hides.
    pub hidden: usize,
    /// While the first list pages in: the rows the server has not sent yet, as its remainingItemCount estimates them.
    pub remaining: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub columns: Option<&'a [Column]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<Vec<Entry<'a>>>,
    /// Left out when unchanged.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub counts: Option<&'a Counts>,
}

/// What the filter chips count, over every row. The store keeps them as rows come and go, so a window does not recount.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Counts {
    pub statuses: BTreeMap<Status, usize>,
    pub problems: usize,
    /// Per Managed by kind, empty for the rows with none.
    pub managers: BTreeMap<String, usize>,
    /// Per value of the column the kind's chips filter by, see `facet`.
    pub values: BTreeMap<String, usize>,
    /// Events only: the rows received, new or changed, which tells how many arrived while the list holds still.
    #[serde(skip_serializing_if = "is_zero")]
    pub received: usize,
}

fn is_zero(n: &usize) -> bool {
    *n == 0
}

/// The column whose values the chips of a `kind` list count: an event's Type, an Argo CD Application's sync status.
fn facet(kind: &str) -> Option<&'static str> {
    match kind {
        "Event" => Some("Type"),
        "Application" => Some(crate::argo::SYNC),
        _ => None,
    }
}

impl Counts {
    fn tally(&mut self, row: &Row, facet: Option<usize>, added: bool) {
        tally(&mut self.statuses, &row.health.status, added);
        tally(&mut self.managers, row.managed_by.as_str(), added);
        if let Some(value) = facet.and_then(|index| row.cells.get(index)?.as_str()) {
            tally(&mut self.values, value, added);
        }
        if added {
            self.problems += row.health.problem as usize;
        } else {
            self.problems -= row.health.problem as usize;
        }
    }
}

/// Counts `key` once more, or once less; a key whose count drops to 0 goes.
fn tally<K, Q>(map: &mut BTreeMap<K, usize>, key: &Q, added: bool)
where
    K: Ord + Borrow<Q>,
    Q: Ord + ToOwned<Owned = K> + ?Sized,
{
    match map.get_mut(key) {
        Some(count) if added => *count += 1,
        None if added => {
            map.insert(key.to_owned(), 1);
        }
        Some(count) if *count > 1 => *count -= 1,
        _ => {
            map.remove(key);
        }
    }
}

/// What a webview last received, to tell whether a batch of changes touches it.
#[derive(Debug, Default)]
pub struct Sent {
    offset: usize,
    limit: usize,
    total: usize,
    count: usize,
    all: usize,
    hidden: usize,
    remaining: usize,
    columns_rev: u64,
    counts: Counts,
    /// Per entry, the rev of a row, or the latest rev and the row count of a group.
    revs: Vec<(u64, usize)>,
}

/// One term of the filter box; a row passes when it matches every term.
#[derive(Debug, PartialEq)]
enum Term {
    /// A case-insensitive substring of the name, the namespace or a cell `kubectl get` shows.
    Text(String),
    Name(String),
    Namespace(String),
    /// A substring of the Node cell, which the server sends though `kubectl get` hides it (priority 1).
    Node(String),
    Status(String),
    Label(Label),
}

#[derive(Debug, PartialEq)]
enum Label {
    Equals(String, String),
    NotEquals(String, String),
    Exists(String),
    Missing(String),
}

#[derive(Default)]
pub struct TableStore {
    /// The kind of the rows, which `health::evaluate` reads some statuses by.
    kind: String,
    columns: Vec<Column>,
    columns_rev: u64,
    /// Slots; `ids` maps a key to its slot, and freed slots are reused.
    rows: Vec<Option<Row>>,
    free: Vec<u32>,
    ids: HashMap<Arc<str>, u32>,
    /// The slots that pass the filter, in sort order. The order is total, so a row is found by binary search.
    view: Vec<u32>,
    sort: Sort,
    filter: Filter,
    grouping: Option<Grouping>,
    terms: Vec<Term>,
    /// The completed pods the filter hides.
    hidden: usize,
    /// The indexes of the columns that `sort` and `filter` name, resolved once per rebuild.
    sort_index: Option<usize>,
    filter_index: Option<usize>,
    /// The custom provenance rules of the context.
    rules: Vec<Rule>,
    counts: Counts,
    /// The index of the `facet` column.
    facet_index: Option<usize>,
    /// When the first Pending row has to be evaluated again, see `Health::due`.
    due: Option<Timestamp>,
    /// See `Window::remaining`.
    remaining: usize,
    /// The last metrics, which a row that arrives meanwhile takes.
    usage: Usage,
    rev: u64,
}

impl Table {
    /// The health of each row of a `kind` list.
    pub fn health<'a>(&'a self, kind: &'a str) -> impl Iterator<Item = Health> + 'a {
        self.rows.iter().map(move |row| {
            let dates = row.object.metadata.dates();
            evaluate(kind, &self.column_definitions, &row.cells, &dates)
        })
    }

    /// Whether the health of a row of a `kind` list depends on dates that only its metadata tells.
    pub(crate) fn needs_dates(&self, kind: &str) -> bool {
        self.rows
            .iter()
            .any(|row| needs_dates(kind, &self.column_definitions, &row.cells))
    }

    pub fn columns(&self) -> &[Column] {
        &self.column_definitions
    }

    /// The namespace, name and cells of each row; the names are empty for rows listed with `includeObject=None`.
    pub fn rows(&self) -> impl Iterator<Item = (&str, &str, &[Value])> {
        self.rows.iter().map(|row| {
            let meta = &row.object.metadata;
            (meta.namespace.as_str(), meta.name.as_str(), &row.cells[..])
        })
    }
}

impl TableStore {
    /// A store of `kind` rows, whose provenance runs the custom `rules` before the built-in ones.
    pub fn new(kind: &str, rules: Vec<Rule>) -> Self {
        Self {
            kind: kind.into(),
            rules,
            ..Self::default()
        }
    }

    pub fn total(&self) -> usize {
        self.view.len()
    }

    /// Bumped by every change, so a caller can skip a flush when nothing happened.
    pub fn rev(&self) -> u64 {
        self.rev
    }

    /// Adds the rows of one page of a list; each page carries the column definitions.
    pub fn apply_page(&mut self, page: impl Into<Arc<Page>>) {
        let page = page.into();
        // Sizing the store from the first page avoids regrowing it on every later one.
        if let Some(remaining) = page.remaining {
            let rows = page.rows.len() + remaining;
            self.rows.reserve(rows);
            self.ids.reserve(rows);
        }
        self.remaining = page.remaining.unwrap_or(0);
        self.apply_rows(&page);
    }

    /// Applies one watch event; each event is a Table of one row, with column definitions only in the first one.
    pub fn apply_event(&mut self, event: WatchEvent<impl Into<Arc<Page>>>) {
        match event {
            WatchEvent::Added(page) | WatchEvent::Modified(page) => self.apply_rows(&page.into()),
            WatchEvent::Deleted(page) => {
                for row in &page.into().rows {
                    self.remove(&row.key);
                }
            }
            WatchEvent::Bookmark(_) | WatchEvent::Error(_) => {}
        }
    }

    /// Applies what a watch sends. After a failed list or watch, or its end, the rows stay as they are.
    pub fn apply_update(&mut self, update: Update) {
        match update {
            Update::Page(page) => self.apply_page(page),
            Update::Event(event) => self.apply_event(event),
            Update::Relisted => self.clear(),
            Update::Failed(_) | Update::Live => {}
        }
    }

    /// Drops every row and keeps the columns and the query, for a watch that lists again.
    pub fn clear(&mut self) {
        self.rows.clear();
        self.free.clear();
        self.ids.clear();
        self.view.clear();
        self.hidden = 0;
        self.remaining = 0;
        // A relist sends every row again; they are not new.
        self.counts = Counts {
            received: self.counts.received,
            ..Counts::default()
        };
        self.rev += 1;
    }

    fn apply_rows(&mut self, page: &Page) {
        self.set_columns(page.columns.clone());
        for row in &page.rows {
            self.upsert(Row::new(row.clone(), &self.rules));
        }
    }

    /// Re-filters and re-sorts every row when the query changed.
    pub fn set_query(&mut self, sort: Sort, filter: Filter) -> Result<(), String> {
        if sort == self.sort && filter == self.filter {
            return Ok(());
        }
        if filter.text != self.filter.text {
            self.terms = parse_filter(&filter.text)?;
        }
        self.sort = sort;
        self.filter = filter;
        self.rebuild();
        Ok(())
    }

    /// Where the metrics of the rows come from: the namespaces the filter shows, empty for every namespace, and the
    /// namespaces of the rows.
    pub fn metrics_scope(&self) -> Scope {
        let visible: BTreeSet<&str> = self
            .rows
            .iter()
            .flatten()
            .map(|row| row.namespace.as_str())
            .collect();
        Scope {
            namespaces: self.filter.namespaces.clone(),
            visible: visible.into_iter().map(Into::into).collect(),
        }
    }

    /// Sets the use of each row from `usage`; a row it leaves out has none.
    pub fn set_usage(&mut self, usage: Usage) {
        let mut key = String::new();
        for row in self.rows.iter_mut().flatten() {
            key.clear();
            key.push_str(&row.namespace);
            key.push('/');
            key.push_str(&row.name);
            let next = usage.get(&key).copied();
            if row.usage != next {
                self.rev += 1;
                row.usage = next;
                row.rev = self.rev;
            }
        }
        self.usage = usage;
    }

    /// Groups the rows by owner, or lists them flat with None. Takes effect on the next window.
    pub fn set_grouping(&mut self, grouping: Option<Grouping>) {
        self.grouping = grouping;
    }

    /// The entries from `offset` (clamped to the total) up to `limit` of them, and records them as sent.
    pub fn window(&self, offset: usize, limit: usize, sent: &mut Sent) -> Window<'_> {
        let (total, offset, rows) = self.entries(offset, limit);
        *sent = Sent {
            offset,
            limit,
            total,
            count: self.view.len(),
            all: self.ids.len(),
            hidden: self.hidden,
            remaining: self.remaining,
            columns_rev: self.columns_rev,
            counts: self.counts.clone(),
            revs: rows.iter().map(Entry::rev).collect(),
        };
        Window {
            total,
            offset,
            count: self.view.len(),
            all: self.ids.len(),
            hidden: self.hidden,
            remaining: self.remaining,
            columns: Some(&self.columns),
            rows: Some(rows),
            counts: Some(&self.counts),
        }
    }

    /// The changes since `sent`, or None when no change touches the sent window, the counts or the columns.
    /// Several changes to one object between two calls reach the webview as one row.
    pub fn update(&self, sent: &mut Sent) -> Option<Window<'_>> {
        let before = std::mem::take(sent);
        let mut window = self.window(before.offset, before.limit, sent);
        let rows_changed = sent.offset != before.offset || sent.revs != before.revs;
        let columns_changed = sent.columns_rev != before.columns_rev;
        let counts_changed = sent.counts != before.counts;
        let sizes = |sent: &Sent| {
            (
                sent.total,
                sent.count,
                sent.all,
                sent.hidden,
                sent.remaining,
            )
        };
        if !rows_changed && !columns_changed && !counts_changed && sizes(sent) == sizes(&before) {
            return None;
        }
        if !counts_changed {
            window.counts = None;
        }
        if !rows_changed {
            window.rows = None;
        }
        if !columns_changed {
            window.columns = None;
        }
        Some(window)
    }

    /// The total, the clamped offset and the entries from it: the view's rows, or grouped, each group in the order of
    /// its first row, followed by its rows when it is expanded.
    fn entries(&self, offset: usize, limit: usize) -> (usize, usize, Vec<Entry<'_>>) {
        let Some(grouping) = &self.grouping else {
            let offset = offset.min(self.view.len());
            let slots = &self.view[offset..(offset + limit).min(self.view.len())];
            let rows = slots.iter().map(|&slot| Entry::Row(self.row(slot)));
            return (self.view.len(), offset, rows.collect());
        };
        // shortcut: regroups the whole view on every window and batch, O(rows); keep the groups in the store if a
        // 50,000-row grouped list shows in the bench.
        let mut index = HashMap::new();
        let mut groups: Vec<(String, Vec<u32>)> = Vec::new();
        for &slot in &self.view {
            let row = self.row(slot);
            let owner = row.owner.as_ref();
            let at = *index
                .entry((
                    row.namespace.as_str(),
                    owner.map(|owner| (&owner.kind, &owner.name)),
                ))
                .or_insert_with(|| {
                    let (kind, name) = owner.map_or(("", ""), |owner| (&owner.kind, &owner.name));
                    groups.push((format!("{}/{kind}/{name}", row.namespace), Vec::new()));
                    groups.len() - 1
                });
            groups[at].1.push(slot);
        }
        let mut lines = Vec::with_capacity(groups.len());
        for (at, (key, slots)) in groups.iter().enumerate() {
            lines.push((at, None));
            if grouping.expanded.contains(key) {
                lines.extend(slots.iter().map(|&slot| (at, Some(slot))));
            }
        }
        let offset = offset.min(lines.len());
        let entries = lines[offset..(offset + limit).min(lines.len())]
            .iter()
            .map(|&(at, slot)| match slot {
                Some(slot) => Entry::Row(self.row(slot)),
                None => {
                    let (key, slots) = &groups[at];
                    Entry::Group {
                        group: self.group(key, slots, grouping.expanded.contains(key)),
                    }
                }
            });
        (lines.len(), offset, entries.collect())
    }

    fn group<'a>(&'a self, key: &str, slots: &[u32], expanded: bool) -> Group<'a> {
        let first = self.row(slots[0]);
        let (kind, name) = first
            .owner
            .as_ref()
            .map_or(("", ""), |owner| (&owner.kind, &owner.name));
        let mut group = Group {
            key: key.into(),
            namespace: &first.namespace,
            kind,
            name,
            rows: slots.len(),
            problems: 0,
            statuses: BTreeMap::new(),
            expanded,
            rev: 0,
        };
        for &slot in slots {
            let row = self.row(slot);
            group.problems += row.health.problem as usize;
            *group.statuses.entry(row.health.status).or_default() += 1;
            group.rev = group.rev.max(row.rev);
        }
        group
    }

    fn set_columns(&mut self, mut columns: Vec<Column>) {
        // The server gives workloads no Status. The rows have no cell for it: their health carries its label.
        if matches!(
            self.kind.as_str(),
            "Deployment" | "StatefulSet" | "DaemonSet"
        ) && !columns.is_empty()
        {
            columns.push(Column {
                name: "Status".into(),
                kind: "string".into(),
                format: String::new(),
                priority: 0,
            });
        }
        if !columns.is_empty() && columns != self.columns {
            self.columns = columns;
            self.rev += 1;
            self.columns_rev = self.rev;
            self.facet_index = facet(&self.kind)
                .and_then(|name| self.columns.iter().position(|column| column.name == name));
            self.counts.values.clear();
            if let Some(index) = self.facet_index {
                for row in self.rows.iter().flatten() {
                    if let Some(value) = row.cells.get(index).and_then(Value::as_str) {
                        tally(&mut self.counts.values, value, true);
                    }
                }
            }
            // The sort and the filter name columns, whose index may have moved.
            self.rebuild();
        }
    }

    fn upsert(&mut self, mut row: Row) {
        self.rev += 1;
        row.rev = self.rev;
        row.health = evaluate(&self.kind, &self.columns, &row.cells, &row.dates);
        self.due = [self.due, row.health.due].into_iter().flatten().min();
        self.counts.tally(&row, self.facet_index, true);
        if self.kind == "Event" {
            self.counts.received += 1;
        }
        let slot = match self.ids.get(&row.key) {
            Some(&slot) => {
                self.unview(slot);
                self.hidden -= self.hides(self.row(slot)) as usize;
                let existing = self.rows[slot as usize]
                    .take()
                    .expect("ids map to live slots");
                // The use comes from the metrics, not from the watch.
                row.usage = existing.usage;
                self.counts.tally(&existing, self.facet_index, false);
                slot
            }
            None => {
                if !self.usage.is_empty() {
                    let key = format!("{}/{}", row.namespace, row.name);
                    row.usage = self.usage.get(&key).copied();
                }
                let slot = self.free.pop().unwrap_or_else(|| {
                    self.rows.push(None);
                    (self.rows.len() - 1) as u32
                });
                self.ids.insert(row.key.clone(), slot);
                slot
            }
        };
        let matched = self.matches(&row);
        let hidden = matched && self.filter.hide_completed && row.health.completed;
        self.hidden += hidden as usize;
        self.rows[slot as usize] = Some(row);
        if matched && !hidden {
            self.view_at(slot);
        }
    }

    /// Evaluates again the Pending rows whose time is up, which become problems without an event.
    pub fn time_out(&mut self) {
        let now = Timestamp::now();
        if self.due.is_none_or(|due| due > now) {
            return;
        }
        self.due = None;
        for slot in 0..self.rows.len() as u32 {
            let Some(row) = &self.rows[slot as usize] else {
                continue;
            };
            let mut health = row.health;
            if health.due.is_some_and(|due| due <= now) {
                health = evaluate(&self.kind, &self.columns, &row.cells, &row.dates);
            }
            self.due = [self.due, health.due].into_iter().flatten().min();
            if health != row.health {
                self.set_health(slot, health);
            }
        }
    }

    fn set_health(&mut self, slot: u32, health: Health) {
        self.rev += 1;
        self.unview(slot);
        let mut row = self.rows[slot as usize]
            .take()
            .expect("the caller names a live slot");
        self.counts.tally(&row, self.facet_index, false);
        (row.health, row.rev) = (health, self.rev);
        self.counts.tally(&row, self.facet_index, true);
        // A Pending row is never a completed one, which the filter may hide.
        let shown = self.matches(&row);
        self.rows[slot as usize] = Some(row);
        if shown {
            self.view_at(slot);
        }
    }

    fn view_at(&mut self, slot: u32) {
        let at = self
            .view
            .partition_point(|&other| self.compare(other, slot).is_lt());
        self.view.insert(at, slot);
    }

    fn remove(&mut self, key: &str) {
        let Some(slot) = self.ids.remove(key) else {
            return;
        };
        self.rev += 1;
        self.unview(slot);
        self.hidden -= self.hides(self.row(slot)) as usize;
        let row = self.rows[slot as usize]
            .take()
            .expect("ids map to live slots");
        self.counts.tally(&row, self.facet_index, false);
        self.free.push(slot);
    }

    fn unview(&mut self, slot: u32) {
        if let Ok(at) = self
            .view
            .binary_search_by(|&other| self.compare(other, slot))
        {
            self.view.remove(at);
        }
    }

    fn rebuild(&mut self) {
        let column = |name: &str| self.columns.iter().position(|column| column.name == name);
        let sort_index = column(&self.sort.column);
        let filter_index = self
            .filter
            .column
            .as_ref()
            .and_then(|wanted| column(&wanted.name));
        (self.sort_index, self.filter_index) = (sort_index, filter_index);
        let mut hidden = 0;
        let mut view: Vec<u32> = (0..self.rows.len() as u32)
            .filter(|&slot| match &self.rows[slot as usize] {
                Some(row) if self.matches(row) => {
                    let hide = self.filter.hide_completed && row.health.completed;
                    hidden += hide as usize;
                    !hide
                }
                _ => false,
            })
            .collect();
        view.sort_unstable_by(|&a, &b| self.compare(a, b));
        (self.view, self.hidden) = (view, hidden);
    }

    /// A completed pod that passes the rest of the filter, which the filter hides.
    fn hides(&self, row: &Row) -> bool {
        self.filter.hide_completed && row.health.completed && self.matches(row)
    }

    fn row(&self, slot: u32) -> &Row {
        self.rows[slot as usize]
            .as_ref()
            .expect("the view holds live slots only")
    }

    /// Sort column first, empty cells last in both directions, then namespace/name and key, so the order is total.
    fn compare(&self, a: u32, b: u32) -> Ordering {
        let (a, b) = (self.row(a), self.row(b));
        let by_column = self.sort_index.map_or(Ordering::Equal, |index| {
            let column = &self.columns[index];
            match (sort_key(a, column, index), sort_key(b, column, index)) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(x), Some(y)) => {
                    let ordering = x.compare(&y);
                    // Age ascending is the newest first, and so is an event's Last Seen.
                    let newest_first = column.name == "Age"
                        || (column.name == "Last Seen" && self.kind == "Event");
                    if self.sort.descending != newest_first {
                        ordering.reverse()
                    } else {
                        ordering
                    }
                }
            }
        });
        by_column
            .then_with(|| a.namespace.cmp(&b.namespace))
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.key.cmp(&b.key))
    }

    fn matches(&self, row: &Row) -> bool {
        let filter = &self.filter;
        (filter.namespaces.is_empty() || filter.namespaces.contains(&row.namespace))
            && (!filter.problems || row.health.problem)
            && filter
                .status
                .is_none_or(|status| status == row.health.status)
            && filter
                .managed_by
                .as_ref()
                .is_none_or(|kind| *kind == row.managed_by)
            && self.terms.iter().all(|term| self.term_matches(term, row))
            && filter.column.as_ref().is_none_or(|wanted| {
                self.filter_index
                    .and_then(|index| row.cells.get(index))
                    .is_some_and(|cell| {
                        wanted
                            .values
                            .iter()
                            .any(|value| cell.as_str() == Some(value))
                    })
            })
    }

    fn term_matches(&self, term: &Term, row: &Row) -> bool {
        let cell = |name: &str, text: &str| {
            self.columns
                .iter()
                .position(|column| column.name == name)
                .and_then(|index| row.cells.get(index)?.as_str())
                .is_some_and(|cell| contains(cell, text))
        };
        let label = |text: &str| row.health.label.is_some_and(|label| contains(label, text));
        match term {
            Term::Text(text) => {
                label(text)
                    || contains(&row.name, text)
                    || contains(&row.namespace, text)
                    || self.columns.iter().zip(&row.cells).any(|(column, cell)| {
                        column.priority == 0
                            && cell.as_str().is_some_and(|cell| contains(cell, text))
                    })
            }
            Term::Name(text) => contains(&row.name, text),
            Term::Namespace(text) => contains(&row.namespace, text),
            Term::Node(text) => cell("Node", text),
            // The cell, such as CrashLoopBackOff, or the health the status chips filter by, such as Failing.
            Term::Status(text) => {
                label(text) || cell("Status", text) || contains(row.health.status.name(), text)
            }
            Term::Label(label) => label.matches(&row.labels),
        }
    }
}

enum SortKey<'a> {
    Number(f64),
    Text(&'a str),
}

impl Entry<'_> {
    fn rev(&self) -> (u64, usize) {
        match self {
            Entry::Row(row) => (row.rev, 0),
            Entry::Group { group } => (group.rev, group.rows),
        }
    }
}

impl SortKey<'_> {
    fn compare(&self, other: &Self) -> Ordering {
        match (self, other) {
            (SortKey::Number(a), SortKey::Number(b)) => a.total_cmp(b),
            (SortKey::Text(a), SortKey::Text(b)) => a.cmp(b),
            (SortKey::Number(_), SortKey::Text(_)) => Ordering::Less,
            (SortKey::Text(_), SortKey::Number(_)) => Ordering::Greater,
        }
    }
}

fn sort_key<'a>(row: &'a Row, column: &Column, index: usize) -> Option<SortKey<'a>> {
    if column.name == "Age" {
        return (!row.created.is_empty()).then_some(SortKey::Text(&row.created));
    }
    // The cell is a duration rendered when the row was sent, so it goes stale; the time does not.
    if column.name == "Last Seen" && !row.last_seen.is_empty() {
        return Some(SortKey::Text(&row.last_seen));
    }
    // Problems first: ascending puts every unhealthy row, then every Application out of sync, before the others, by
    // namespace and name.
    if column.name == "Status" {
        let rank = if row.health.problem {
            0.0
        } else if row.health.out_of_sync {
            1.0
        } else {
            2.0
        };
        return Some(SortKey::Number(rank));
    }
    match row.cells.get(index)? {
        Value::Number(number) => number.as_f64().map(SortKey::Number),
        Value::Bool(flag) => Some(SortKey::Number(*flag as u8 as f64)),
        Value::String(text) => match column.kind.as_str() {
            "number" | "integer" => text.parse().ok().map(SortKey::Number),
            // The server renders date cells as a duration since then, like `3d4h`.
            "date" => duration_secs(text).map(SortKey::Number),
            _ => Some(SortKey::Text(text)),
        },
        _ => None,
    }
}

/// Seconds in a Kubernetes human duration such as `2y10d`, `5h30m` or `45s`.
pub(crate) fn duration_secs(text: &str) -> Option<f64> {
    let (mut total, mut number) = (0.0, None::<f64>);
    for c in text.chars() {
        if let Some(digit) = c.to_digit(10) {
            number = Some(number.unwrap_or(0.0) * 10.0 + digit as f64);
            continue;
        }
        let unit = match c {
            'y' => 365.0 * 86400.0,
            'd' => 86400.0,
            'h' => 3600.0,
            'm' => 60.0,
            's' => 1.0,
            _ => return None,
        };
        total += number.take()? * unit;
    }
    number.is_none().then_some(total)
}

/// shortcut: ASCII case folding only, which covers Kubernetes names; non-ASCII text matches case-sensitively.
fn contains(haystack: &str, needle: &str) -> bool {
    haystack
        .as_bytes()
        .windows(needle.len())
        .any(|window| window.eq_ignore_ascii_case(needle.as_bytes()))
}

impl Label {
    fn matches(&self, labels: &[(String, String)]) -> bool {
        let get = |key: &str| {
            labels
                .iter()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v.as_str())
        };
        match self {
            Label::Equals(key, value) => get(key) == Some(value),
            Label::NotEquals(key, value) => get(key) != Some(value),
            Label::Exists(key) => get(key).is_some(),
            Label::Missing(key) => get(key).is_none(),
        }
    }
}

/// The terms of the filter box, split on spaces outside double quotes: `name:`, `ns:` or `namespace:`, `node:` and
/// `status:` match a substring of that field, `label:` takes a selector, and a bare `k=v`, `k!=v` or `!k` is a label
/// term. Any other word, an unknown `key:` included, is a substring term. Only an invalid `label:` selector is an error.
fn parse_filter(text: &str) -> Result<Vec<Term>, String> {
    let (mut words, mut word, mut quoted) = (Vec::new(), String::new(), false);
    for c in text.chars() {
        match c {
            '"' => quoted = !quoted,
            c if c.is_whitespace() && !quoted => words.push(std::mem::take(&mut word)),
            c => word.push(c),
        }
    }
    words.push(word);
    let mut terms = Vec::new();
    for word in words.into_iter().filter(|word| !word.is_empty()) {
        if let Some((key, value)) = word.split_once(':') {
            let field: Option<fn(String) -> Term> = match key.to_ascii_lowercase().as_str() {
                "name" => Some(Term::Name),
                "ns" | "namespace" => Some(Term::Namespace),
                "node" => Some(Term::Node),
                "status" => Some(Term::Status),
                "label" => {
                    terms.extend(parse_selector(value)?.into_iter().map(Term::Label));
                    continue;
                }
                _ => None,
            };
            if let Some(field) = field {
                // A key without its value yet, while the user types, filters nothing out.
                if !value.is_empty() {
                    terms.push(field(value.into()));
                }
                continue;
            }
        }
        match parse_selector(&word) {
            Ok(labels) if word.contains('=') || word.starts_with('!') => {
                terms.extend(labels.into_iter().map(Term::Label))
            }
            _ => terms.push(Term::Text(word)),
        }
    }
    Ok(terms)
}

/// shortcut: equality-based selectors only; add `in`/`notin` when a view needs set-based ones.
fn parse_selector(selector: &str) -> Result<Vec<Label>, String> {
    selector
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(|part| {
            let label = if let Some((key, value)) = part.split_once("!=") {
                Label::NotEquals(key.trim().into(), value.trim().into())
            } else if let Some((key, value)) =
                part.split_once("==").or_else(|| part.split_once('='))
            {
                Label::Equals(key.trim().into(), value.trim().into())
            } else if let Some(key) = part.strip_prefix('!') {
                Label::Missing(key.trim().into())
            } else {
                Label::Exists(part.into())
            };
            match &label {
                Label::Equals(key, _)
                | Label::NotEquals(key, _)
                | Label::Exists(key)
                | Label::Missing(key)
                    if key.is_empty() || key.contains([' ', '(', ')', '!', '=']) =>
                {
                    Err(format!("invalid label selector: {part}"))
                }
                _ => Ok(label),
            }
        })
        .collect()
}

impl From<TableRow> for RowData {
    fn from(row: TableRow) -> Self {
        let containers: Vec<&Quantities> = row
            .object
            .spec
            .containers
            .iter()
            .map(|container| &container.resources.limits)
            .collect();
        let limits =
            crate::list_metrics::limits(row.object.status.allocatable.as_ref(), &containers);
        let last_seen = match row.object.involved_object {
            Some(_) => row.object.last_seen().to_owned(),
            None => String::new(),
        };
        let dates = row.object.metadata.dates();
        let RowMeta {
            name,
            namespace,
            uid,
            resource_version,
            creation_timestamp,
            mut labels,
            mut annotations,
            owner_references,
            ..
        } = row.object.metadata;
        let mut cells = row.cells;
        // The rows live as long as the watch, and parsing leaves room for more.
        cells.shrink_to_fit();
        labels.shrink_to_fit();
        annotations.shrink_to_fit();
        RowData {
            key: if uid.is_empty() {
                format!("{namespace}/{name}").into()
            } else {
                uid.into()
            },
            namespace,
            name,
            created: creation_timestamp,
            cells,
            involved: row.object.involved_object,
            last_seen,
            limits,
            resource_version,
            dates,
            labels,
            annotations,
            owner: owner_references.into_iter().find(|owner| owner.controller),
        }
    }
}

impl Row {
    /// The row of a view, with its provenance; the custom `rules` run before the built-in ones.
    fn new(data: Arc<RowData>, rules: &[Rule]) -> Self {
        let provenance = provenance::evaluate(
            &Facts {
                labels: &data.labels,
                annotations: &data.annotations,
                controller: data.owner.as_ref(),
                managers: &[],
            },
            rules,
        );
        Row {
            health: Health::default(),
            managed_by: provenance.kind().into(),
            usage: None,
            rev: 0,
            data,
        }
    }
}

pub(crate) fn nullable<'de, D: Deserializer<'de>, T: Default + Deserialize<'de>>(
    deserializer: D,
) -> Result<T, D::Error> {
    Ok(Option::deserialize(deserializer)?.unwrap_or_default())
}

/// Reads a JSON object of strings, or null, as pairs: a few labels fit a Vec better than a map.
pub(crate) fn pairs<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<(String, String)>, D::Error> {
    struct Pairs;
    impl<'de> Visitor<'de> for Pairs {
        type Value = Vec<(String, String)>;
        fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
            formatter.write_str("a map of strings")
        }
        fn visit_unit<E>(self) -> Result<Self::Value, E> {
            Ok(Vec::new())
        }
        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
            let mut pairs = Vec::with_capacity(map.size_hint().unwrap_or(0));
            while let Some(pair) = map.next_entry()? {
                pairs.push(pair);
            }
            Ok(pairs)
        }
    }
    deserializer.deserialize_any(Pairs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn pod(namespace: &str, name: &str, status: &str, restarts: i64, age: &str) -> Value {
        json!({
            "cells": [name, status, restarts, "5m", format!("10.0.0.{restarts}")],
            "object": { "metadata": {
                "namespace": namespace, "name": name, "uid": format!("uid-{namespace}-{name}"),
                "creationTimestamp": age, "labels": { "app": namespace, "tier": "web" },
                "managedFields": [{ "manager": "kubectl" }],
            }},
        })
    }

    fn pod_on(namespace: &str, name: &str, status: &str, node: &str) -> Value {
        let mut row = pod(namespace, name, status, 0, "");
        row["cells"] = json!([name, status, node]);
        row
    }

    fn page(rows: Vec<Value>) -> Table {
        table(json!({
            "kind": "Table",
            "columnDefinitions": [
                { "name": "Name", "type": "string", "format": "name", "priority": 0 },
                { "name": "Status", "type": "string", "priority": 0 },
                { "name": "Restarts", "type": "integer", "priority": 0 },
                { "name": "Age", "type": "string", "priority": 0 },
                { "name": "IP", "type": "string", "priority": 1 },
            ],
            "rows": rows,
        }))
    }

    fn table(json: Value) -> Table {
        serde_json::from_value(json).unwrap()
    }

    fn event(row: Value) -> Table {
        table(json!({ "kind": "Table", "rows": [row] }))
    }

    fn store(rows: Vec<Value>) -> TableStore {
        let mut store = TableStore::default();
        store.apply_page(page(rows));
        store
    }

    fn names(store: &TableStore) -> Vec<String> {
        let window = store.window(0, usize::MAX, &mut Sent::default());
        window
            .rows
            .unwrap()
            .iter()
            .map(|entry| match entry {
                Entry::Row(row) => format!("{}/{}", row.namespace, row.name),
                Entry::Group { group } => format!("[{}]", group.key),
            })
            .collect()
    }

    fn row<'a>(entry: &Entry<'a>) -> &'a Row {
        match entry {
            Entry::Row(row) => row,
            Entry::Group { .. } => panic!("a group, not a row"),
        }
    }

    fn sorted(column: &str, descending: bool) -> Sort {
        Sort {
            column: column.into(),
            descending,
        }
    }

    fn sample() -> TableStore {
        store(vec![
            pod("b", "web", "Running", 2, "2026-01-02T00:00:00Z"),
            pod("a", "db", "Pending", 0, "2026-01-03T00:00:00Z"),
            pod("a", "web", "Running", 2, "2026-01-01T00:00:00Z"),
        ])
    }

    #[test]
    fn sets_the_use_of_the_rows_and_sends_only_the_rows_it_changed() {
        let mut limited = pod("a", "web", "Running", 0, "2026-01-01T00:00:00Z");
        limited["object"]["spec"] =
            json!({ "containers": [{ "resources": { "limits": { "cpu": "500m" } } }] });
        let mut store = store(vec![
            limited,
            pod("b", "web", "Running", 0, "2026-01-01T00:00:00Z"),
        ]);
        let mut sent = Sent::default();
        store.window(0, 10, &mut sent);
        let web = Amount {
            cpu: 0.1,
            memory: 1024.0,
        };

        store.set_usage(Usage::from([("a/web".into(), web)]));
        let update = store.update(&mut sent).unwrap();
        let rows = update.rows.unwrap();
        assert_eq!(row(&rows[0]).usage, Some(web));
        assert_eq!(
            row(&rows[0]).limits,
            Some(Limits {
                cpu: Some(0.5),
                memory: None
            })
        );
        assert_eq!(row(&rows[1]).usage, None);

        store.set_usage(Usage::from([("a/web".into(), web)]));
        assert!(store.update(&mut sent).is_none());
        // A watch event keeps the use until the next metrics.
        store.apply_event(WatchEvent::Modified(event(pod(
            "a",
            "web",
            "Running",
            1,
            "2026-01-01T00:00:00Z",
        ))));
        // So does a row that arrives after the metrics.
        store.set_usage(Usage::from([("a/web".into(), web), ("c/web".into(), web)]));
        store.apply_page(page(vec![
            pod("c", "web", "Running", 0, "2026-01-01T00:00:00Z"),
            pod("d", "web", "Running", 0, "2026-01-01T00:00:00Z"),
        ]));
        let window = store.window(0, 10, &mut sent);
        let rows = window.rows.unwrap();
        assert_eq!(row(&rows[0]).usage, Some(web));
        assert_eq!(row(&rows[2]).usage, Some(web));
        assert_eq!(row(&rows[3]).usage, None);
    }

    #[test]
    fn keeps_cells_and_the_metadata_a_list_needs() {
        let store = store(vec![pod("a", "web", "Running", 1, "2026-01-01T00:00:00Z")]);
        let window = store.window(0, 10, &mut Sent::default());

        assert_eq!(window.columns.unwrap().len(), 5);
        let row = row(&window.rows.unwrap()[0]);
        assert_eq!(
            (&*row.key, row.created.as_str(), row.cells[1].as_str()),
            ("uid-a-web", "2026-01-01T00:00:00Z", Some("Running"))
        );
        assert_eq!(
            row.labels,
            vec![("app".into(), "a".into()), ("tier".into(), "web".into())]
        );
    }

    #[test]
    fn reads_the_nulls_of_later_watch_events() {
        let mut store = store(vec![]);
        let mut row = pod("a", "web", "Running", 1, "");
        row["object"]["metadata"]["labels"] = Value::Null;
        store.apply_event(WatchEvent::Added(table(
            json!({ "columnDefinitions": null, "rows": [row] }),
        )));
        assert_eq!(names(&store), ["a/web"]);
    }

    #[test]
    fn keys_rows_without_uid_by_namespace_and_name() {
        let mut row = pod("a", "web", "Running", 1, "");
        row["object"]["metadata"]
            .as_object_mut()
            .unwrap()
            .remove("uid");
        let mut store = store(vec![row.clone()]);
        store.apply_event(WatchEvent::Deleted(event(row)));
        assert_eq!(store.total(), 0);
    }

    #[test]
    fn sorts_by_namespace_and_name_by_default() {
        assert_eq!(names(&sample()), ["a/db", "a/web", "b/web"]);
    }

    #[test]
    fn sorts_integer_columns_as_numbers_and_breaks_ties_by_namespace_and_name() {
        let mut store = sample();
        store.apply_page(page(vec![pod("c", "x", "Running", 10, "")]));
        store
            .set_query(sorted("Restarts", false), Filter::default())
            .unwrap();
        assert_eq!(names(&store), ["a/db", "a/web", "b/web", "c/x"]);

        store
            .set_query(sorted("Restarts", true), Filter::default())
            .unwrap();
        assert_eq!(names(&store), ["c/x", "a/web", "b/web", "a/db"]);
    }

    #[test]
    fn sorts_age_by_creation_timestamp_newest_first() {
        let mut store = sample();
        store
            .set_query(sorted("Age", false), Filter::default())
            .unwrap();
        assert_eq!(names(&store), ["a/db", "b/web", "a/web"]);
    }

    #[test]
    fn puts_empty_cells_last_in_both_directions() {
        let mut store = sample();
        let mut empty = pod("a", "aaa", "Running", 0, "");
        empty["cells"][2] = Value::Null;
        store.apply_page(page(vec![empty]));
        for descending in [false, true] {
            store
                .set_query(sorted("Restarts", descending), Filter::default())
                .unwrap();
            assert_eq!(names(&store).last().unwrap(), "a/aaa");
        }
    }

    #[test]
    fn sorts_date_columns_by_the_duration_they_render() {
        let mut store = TableStore::default();
        let row = |name: &str, since: &str| json!({ "cells": [name, since], "object": { "metadata": { "name": name } } });
        store.apply_page(table(json!({
            "columnDefinitions": [{ "name": "Name", "type": "string" }, { "name": "Expires", "type": "date" }],
            "rows": [row("a", "2d"), row("b", "5h30m"), row("c", "1y"), row("d", "<unknown>")],
        })));
        store
            .set_query(sorted("Expires", false), Filter::default())
            .unwrap();
        assert_eq!(names(&store), ["/b", "/a", "/c", "/d"]);
    }

    #[test]
    fn parses_kubernetes_durations() {
        assert_eq!(duration_secs("1y2d"), Some(367.0 * 86400.0));
        assert_eq!(duration_secs("5h30m15s"), Some(19815.0));
        assert_eq!(duration_secs("<invalid>"), None);
        assert_eq!(duration_secs("5"), None);
    }

    #[test]
    fn filters_text_case_insensitively_over_name_namespace_and_visible_cells() {
        let mut store = sample();
        let text = |text: &str| Filter {
            text: text.into(),
            ..Filter::default()
        };
        store.set_query(Sort::default(), text("WEB")).unwrap();
        assert_eq!(names(&store), ["a/web", "b/web"]);
        store.set_query(Sort::default(), text("pend")).unwrap();
        assert_eq!(names(&store), ["a/db"]);
        // IP is a wide column, which the list does not show.
        store.set_query(Sort::default(), text("10.0.0")).unwrap();
        assert_eq!(names(&store), Vec::<String>::new());
    }

    #[test]
    fn filters_by_namespace_label_and_status_column() {
        let mut store = sample();
        let filter = Filter {
            namespaces: vec!["a".into()],
            text: "tier=web,app!=b,app !missing".into(),
            column: Some(ColumnFilter {
                name: "Status".into(),
                values: vec!["Running".into()],
            }),
            ..Filter::default()
        };
        store.set_query(Sort::default(), filter).unwrap();
        assert_eq!(names(&store), ["a/web"]);

        let text = |text: &str| Filter {
            text: text.into(),
            ..Filter::default()
        };
        store
            .set_query(Sort::default(), text("label:app==b"))
            .unwrap();
        assert_eq!(names(&store), ["b/web"]);
        assert!(
            store
                .set_query(Sort::default(), text("label:\"app in (a)\""))
                .is_err()
        );
    }

    #[test]
    fn parses_the_filter_box_into_terms() {
        use Label::{Equals, Exists, Missing, NotEquals};
        use Term::{Name, Namespace, Node, Text};
        let terms = |text: &str| parse_filter(text).unwrap();
        assert_eq!(
            terms(r#" name:"my pod" NS:apps namespace:kube node:w1 status:crash"#),
            [
                Name("my pod".into()),
                Namespace("apps".into()),
                Namespace("kube".into()),
                Node("w1".into()),
                Term::Status("crash".into()),
            ]
        );
        assert_eq!(
            terms("label:a=b,c a!=b !d e"),
            [
                Term::Label(Equals("a".into(), "b".into())),
                Term::Label(Exists("c".into())),
                Term::Label(NotEquals("a".into(), "b".into())),
                Term::Label(Missing("d".into())),
                Text("e".into()),
            ]
        );
        // Unknown keys, image tags and a key still without its value never hide every row.
        assert_eq!(
            terms("foo:bar nginx:1.25 name: = !"),
            [
                Text("foo:bar".into()),
                Text("nginx:1.25".into()),
                Text("=".into()),
                Text("!".into()),
            ]
        );
        assert_eq!(terms(r#""two words""#), [Text("two words".into())]);
        assert!(parse_filter("label:=x").is_err());
    }

    #[test]
    fn filters_by_field_terms_together() {
        let mut store = TableStore::new("Pod", Vec::new());
        store.apply_page(table(json!({
            "kind": "Table",
            "columnDefinitions": [
                { "name": "Name", "type": "string", "format": "name", "priority": 0 },
                { "name": "Status", "type": "string", "priority": 0 },
                { "name": "Node", "type": "string", "priority": 1 },
            ],
            "rows": [
                pod_on("a", "grafana-1", "Running", "worker-1"),
                pod_on("b", "grafana-2", "CrashLoopBackOff", "worker-2"),
                pod_on("a", "loki-1", "Running", "worker-2"),
            ],
        })));
        let text = |text: &str| Filter {
            text: text.into(),
            ..Filter::default()
        };
        let cases = [
            ("name:grafana", vec!["a/grafana-1", "b/grafana-2"]),
            ("name:grafana node:worker-2", vec!["b/grafana-2"]),
            ("ns:a status:running", vec!["a/grafana-1", "a/loki-1"]),
            ("status:crash", vec!["b/grafana-2"]),
            // The Node column is hidden, so a bare word does not match it.
            ("worker", vec![]),
            ("name:loki label:app=a", vec!["a/loki-1"]),
        ];
        for (filter, expected) in cases {
            store.set_query(Sort::default(), text(filter)).unwrap();
            assert_eq!(names(&store), expected, "{filter}");
        }
        let window = store.window(0, 10, &mut Sent::default());
        assert_eq!((window.count, window.all), (1, 3));
    }

    /// A Deployment whose object changed `ago` before now.
    fn deployment(name: &str, ready: &str, ago: jiff::SignedDuration) -> Value {
        json!({
            "cells": [name, ready, 2, "9d"],
            "object": { "metadata": {
                "namespace": "a", "name": name, "creationTimestamp": "2026-01-01T00:00:00Z",
                "managedFields": [{ "manager": "helm", "time": Timestamp::now() - ago }],
            } },
        })
    }

    fn deployments(rows: Vec<Value>) -> Table {
        serde_json::from_value(json!({
            "columnDefinitions": [
                { "name": "Name", "type": "string" },
                { "name": "Ready", "type": "string" },
                { "name": "Up-to-date", "type": "integer" },
                { "name": "Age", "type": "string" },
            ],
            "rows": rows,
        }))
        .unwrap()
    }

    #[test]
    fn gives_workloads_a_status_to_sort_and_filter_by() {
        let mut store = TableStore::new("Deployment", Vec::new());
        let old = jiff::SignedDuration::from_hours(1);
        store.apply_page(deployments(vec![
            deployment("api", "2/2", old),
            deployment("web", "0/2", old),
        ]));
        store
            .set_query(sorted("Status", false), Filter::default())
            .unwrap();
        assert_eq!(names(&store), ["a/web", "a/api"]);
        assert_eq!(store.counts.problems, 1);
        let window = store.window(0, 1, &mut Sent::default());
        assert_eq!(window.columns.unwrap().last().unwrap().name, "Status");
        assert_eq!(
            serde_json::to_value(row(&window.rows.unwrap()[0])).unwrap()["health"],
            json!({ "status": "fail", "problem": true, "label": "Failing" })
        );
        let available = Filter {
            text: "status:available".into(),
            ..Filter::default()
        };
        store.set_query(sorted("Status", false), available).unwrap();
        assert_eq!(names(&store), ["a/api"]);
        // A page with the server's columns again does not count as a change of columns.
        let columns_rev = store.columns_rev;
        store.apply_page(deployments(Vec::new()));
        assert_eq!(store.columns_rev, columns_rev);
    }

    #[test]
    fn a_rollout_that_times_out_becomes_a_problem_without_an_event() {
        let mut store = TableStore::new("Deployment", Vec::new());
        let almost = jiff::SignedDuration::from_millis(299_700);
        store.apply_page(deployments(vec![
            deployment("api", "2/2", almost),
            deployment("web", "0/2", almost),
        ]));
        store
            .set_query(sorted("Status", false), Filter::default())
            .unwrap();
        store.time_out();
        assert_eq!(
            (names(&store), store.counts.problems),
            (vec!["a/api".into(), "a/web".into()], 0)
        );
        std::thread::sleep(std::time::Duration::from_millis(400));
        store.time_out();
        assert_eq!(
            (names(&store), store.counts.problems),
            (vec!["a/web".into(), "a/api".into()], 1)
        );
        assert_eq!(store.due, None);
    }

    #[test]
    fn sorts_problems_first_and_filters_them() {
        let mut store = TableStore::new("Pod", Vec::new());
        // The Age cells say 5m: not yet Pending for too long.
        store.apply_page(page(vec![
            pod("a", "web", "Running", 0, ""),
            pod("b", "api", "CrashLoopBackOff", 3, ""),
            pod("a", "job", "Completed", 0, ""),
            pod("a", "db", "Pending", 0, ""),
            pod("c", "img", "ImagePullBackOff", 0, ""),
        ]));
        store
            .set_query(sorted("Status", false), Filter::default())
            .unwrap();
        assert_eq!(names(&store), ["b/api", "c/img", "a/db", "a/job", "a/web"]);

        let problems = Filter {
            problems: true,
            ..Filter::default()
        };
        store.set_query(sorted("Status", false), problems).unwrap();
        assert_eq!(names(&store), ["b/api", "c/img"]);
        let window = store.window(0, 1, &mut Sent::default());
        assert!(row(&window.rows.unwrap()[0]).health.problem);
    }

    #[test]
    fn sorts_applications_unhealthy_then_out_of_sync_first() {
        let mut store = TableStore::new("Application", Vec::new());
        let app = |name: &str, health: &str, sync: &str| json!({ "cells": [name, health, sync], "object": { "metadata": { "name": name, "namespace": "argocd" } } });
        store.apply_page(table(json!({
            "columnDefinitions": [
                { "name": "Name", "type": "string" },
                { "name": "Status", "type": "string" },
                { "name": crate::argo::SYNC, "type": "string" },
            ],
            "rows": [
                app("a", "Healthy", "Synced"),
                app("b", "Healthy", "OutOfSync"),
                app("c", "Progressing", "Synced"),
                app("d", "Degraded", "Synced"),
                app("e", "Missing", "OutOfSync"),
            ],
        })));
        store
            .set_query(sorted("Status", false), Filter::default())
            .unwrap();
        assert_eq!(
            names(&store),
            ["argocd/d", "argocd/e", "argocd/b", "argocd/a", "argocd/c"]
        );
    }

    #[test]
    fn applies_the_updates_of_a_watch() {
        let mut store = TableStore::default();
        let page = json!({
            "columnDefinitions": [{ "name": "Name", "type": "string" }],
            "rows": [pod("a", "web", "Running", 0, "")],
        });
        store.apply_update(Update::Page(table(page).into()));
        let added = WatchEvent::Added(event(pod("a", "db", "Running", 0, "")).into());
        store.apply_update(Update::Event(added));
        assert_eq!(names(&store), ["a/db", "a/web"]);

        store.apply_update(Update::Relisted);
        assert_eq!((names(&store).len(), store.columns.len()), (0, 1));
    }

    #[test]
    fn serializes_a_row_as_the_webview_reads_it() {
        let mut web = owned("a", "web", "Running", "ReplicaSet/web");
        web["object"]["spec"] = json!({ "containers": [{ "resources": { "limits": { "cpu": "1", "memory": "2k" } } }] });
        let mut store = TableStore::new("Pod", Vec::new());
        store.apply_page(page(vec![web]));
        let amount = Amount {
            cpu: 0.5,
            memory: 1024.0,
        };
        store.set_usage(Usage::from([("a/web".into(), amount)]));

        let window = store.window(0, 1, &mut Sent::default());
        assert_eq!(
            serde_json::to_value(window.rows.unwrap()).unwrap(),
            json!([{
                "key": "uid-a-web", "namespace": "a", "name": "web", "created": "",
                "cells": ["web", "Running", 0, "5m", "10.0.0.0"],
                "health": { "status": "ok", "problem": false },
                "managedBy": "ReplicaSet",
                "usage": { "cpu": 0.5, "memory": 1024.0 },
                "limits": { "cpu": 1.0, "memory": 2000.0 },
            }])
        );
    }

    #[test]
    fn views_with_rules_of_their_own_share_the_rows_of_a_page() {
        let rules: Vec<Rule> = serde_json::from_value(json!([
            { "layer": "managed", "field": "label", "key": "tier", "shows": "Tier" },
        ]))
        .unwrap();
        let shared: Arc<Page> = page(vec![pod("a", "web", "Running", 0, "")]).into();
        let mut views = [
            TableStore::new("Pod", rules),
            TableStore::new("Pod", Vec::new()),
        ];
        for view in &mut views {
            view.apply_update(Update::Page(shared.clone()));
        }
        views[0].set_usage(Usage::from([("a/web".into(), Amount::default())]));

        let [one, other] = &views;
        assert_eq!(
            (&*one.row(0).managed_by, &*other.row(0).managed_by),
            ("Tier", "")
        );
        assert!(one.row(0).usage.is_some() && other.row(0).usage.is_none());
        assert!(Arc::ptr_eq(&one.row(0).data, &other.row(0).data));
    }

    #[test]
    fn filters_by_the_labels_a_watch_event_changes() {
        let mut store = sample();
        let filter = Filter {
            text: "tier=api".into(),
            ..Filter::default()
        };
        store.set_query(Sort::default(), filter).unwrap();
        assert!(names(&store).is_empty());

        let mut moved = pod("a", "db", "Running", 0, "");
        moved["object"]["metadata"]["labels"] = json!({ "tier": "api" });
        store.apply_event(WatchEvent::Modified(event(moved)));
        assert_eq!(names(&store), ["a/db"]);
    }

    #[test]
    fn keeps_sort_and_filter_up_to_date_on_watch_events() {
        let mut store = sample();
        let filter = Filter {
            column: Some(ColumnFilter {
                name: "Status".into(),
                values: vec!["Running".into()],
            }),
            ..Filter::default()
        };
        store.set_query(sorted("Restarts", false), filter).unwrap();
        assert_eq!(names(&store), ["a/web", "b/web"]);

        store.apply_event(WatchEvent::Modified(event(pod(
            "a", "db", "Running", 5, "",
        ))));
        store.apply_event(WatchEvent::Added(event(pod("c", "new", "Running", 1, ""))));
        store.apply_event(WatchEvent::Added(event(pod(
            "c", "hidden", "Pending", 1, "",
        ))));
        store.apply_event(WatchEvent::Modified(event(pod(
            "b", "web", "Failed", 2, "",
        ))));
        assert_eq!(names(&store), ["c/new", "a/web", "a/db"]);

        store.apply_event(WatchEvent::Deleted(event(pod(
            "a", "web", "Running", 2, "",
        ))));
        assert_eq!(names(&store), ["c/new", "a/db"]);
        // The hidden row is still stored and shows when the filter changes.
        store
            .set_query(sorted("Restarts", false), Filter::default())
            .unwrap();
        assert_eq!(names(&store), ["c/hidden", "c/new", "b/web", "a/db"]);
    }

    #[test]
    fn clamps_the_window_to_the_rows() {
        let store = sample();
        let window = store.window(1, 10, &mut Sent::default());
        assert_eq!(
            (window.total, window.offset, window.rows.unwrap().len()),
            (3, 1, 2)
        );
        let window = store.window(7, 10, &mut Sent::default());
        assert_eq!(
            (window.total, window.offset, window.rows.unwrap().len()),
            (3, 3, 0)
        );
    }

    #[test]
    fn sends_an_update_only_when_a_change_touches_the_window_or_the_count() {
        let mut store = sample();
        let mut sent = Sent::default();
        store.window(0, 2, &mut sent);
        assert_eq!(store.update(&mut sent), None);

        // b/web is below the window: nothing to send, unless its health changes the counts.
        store.apply_event(WatchEvent::Modified(event(pod(
            "b", "web", "Running", 3, "",
        ))));
        assert_eq!(store.update(&mut sent), None);
        store.apply_event(WatchEvent::Modified(event(pod(
            "b", "web", "Failed", 3, "",
        ))));
        let update = store.update(&mut sent).unwrap();
        assert_eq!((update.rows, update.columns), (None, None));
        assert_eq!(update.counts.unwrap().statuses[&Status::Failing], 1);

        // A row added below the window changes the count only.
        store.apply_event(WatchEvent::Added(event(pod("c", "x", "Running", 0, ""))));
        let update = store.update(&mut sent).unwrap();
        assert_eq!((update.total, update.rows, update.columns), (4, None, None));

        // Two changes to one row in the window collapse into its latest state.
        store.apply_event(WatchEvent::Modified(event(pod(
            "a", "db", "Running", 1, "",
        ))));
        store.apply_event(WatchEvent::Modified(event(pod("a", "db", "Failed", 4, ""))));
        let rows = store.update(&mut sent).unwrap().rows.unwrap();
        assert_eq!(row(&rows[0]).cells[1], "Failed");
        assert_eq!(store.update(&mut sent), None);

        // A row added above the window shifts it.
        store.apply_event(WatchEvent::Added(event(pod(
            "0", "first", "Running", 0, "",
        ))));
        let rows = store.update(&mut sent).unwrap().rows.unwrap();
        assert_eq!(row(&rows[0]).name, "first");
    }

    fn owned(namespace: &str, name: &str, status: &str, owner: &str) -> Value {
        let mut row = pod(namespace, name, status, 0, "");
        if let Some((kind, owner)) = owner.split_once('/') {
            row["object"]["metadata"]["ownerReferences"] = json!([
                { "apiVersion": "v1", "kind": "Node", "name": "n1", "uid": "u0" },
                { "apiVersion": "apps/v1", "kind": kind, "name": owner, "uid": "u1", "controller": true },
            ]);
        }
        row
    }

    fn grouped(expanded: &[&str]) -> Option<Grouping> {
        Some(Grouping {
            expanded: expanded.iter().map(|key| (*key).into()).collect(),
        })
    }

    #[test]
    fn shows_and_filters_by_what_manages_each_row_and_lists_the_kinds() {
        let mut helm = owned("a", "grafana", "Running", "");
        helm["object"]["metadata"]["annotations"] =
            json!({ "meta.helm.sh/release-name": "grafana" });
        let custom: Vec<Rule> = serde_json::from_value(json!([
            { "layer": "managed", "field": "label", "key": "tier", "value": "web", "shows": "Web tier" },
        ]))
        .unwrap();
        let mut store = TableStore::new("Pod", custom);
        store.apply_page(page(vec![
            owned("a", "web-1", "Running", "ReplicaSet/web"),
            helm,
            owned("b", "web-1", "Running", "StatefulSet/web"),
        ]));
        let mut sent = Sent::default();
        let window = store.window(0, 10, &mut sent);
        let managed: Vec<_> = window
            .rows
            .unwrap()
            .iter()
            .map(|entry| row(entry).managed_by.as_str())
            .collect();
        // The sample pods carry tier=web, which the custom rule reads when no controller owns them.
        assert_eq!(managed, ["Web tier", "ReplicaSet", "StatefulSet"]);
        let managers = &window.counts.unwrap().managers;
        assert_eq!(
            managers.iter().collect::<Vec<_>>(),
            [
                (&"ReplicaSet".into(), &1),
                (&"StatefulSet".into(), &1),
                (&"Web tier".into(), &1)
            ]
        );

        let only = |kind: &str| Filter {
            managed_by: Some(kind.into()),
            ..Filter::default()
        };
        store
            .set_query(Sort::default(), only("ReplicaSet"))
            .unwrap();
        assert_eq!(names(&store), ["a/web-1"]);

        // The counts follow the rows, and go out only when they change.
        store.update(&mut sent);
        store.apply_event(WatchEvent::Added(event(owned(
            "c",
            "x",
            "Running",
            "ReplicaSet/x",
        ))));
        assert_eq!(
            store.update(&mut sent).unwrap().counts.unwrap().managers["ReplicaSet"],
            2
        );
        store.apply_event(WatchEvent::Modified(event(owned(
            "c",
            "x",
            "Running",
            "ReplicaSet/x",
        ))));
        assert_eq!(store.update(&mut sent).unwrap().counts, None);
        store.apply_event(WatchEvent::Deleted(event(owned(
            "b", "web-1", "Running", "",
        ))));
        let counts = store.update(&mut sent).unwrap().counts.unwrap();
        assert_eq!(
            counts.managers.keys().collect::<Vec<_>>(),
            ["ReplicaSet", "Web tier"]
        );
    }

    #[test]
    fn counts_the_rows_per_status_as_they_change_and_filters_by_one() {
        let mut store = TableStore::new("Pod", Vec::new());
        store.apply_page(page(vec![
            pod("a", "web", "Running", 0, ""),
            pod("a", "db", "CrashLoopBackOff", 3, ""),
            pod("a", "old", "Terminating", 0, ""),
        ]));
        let mut sent = Sent::default();
        let counts = store.window(0, 10, &mut sent).counts.unwrap().clone();
        assert_eq!(
            counts.statuses,
            BTreeMap::from([
                (Status::Ok, 1),
                (Status::Terminating, 1),
                (Status::Failing, 1)
            ])
        );
        assert_eq!(counts.problems, 1);

        store.apply_event(WatchEvent::Modified(event(pod(
            "a", "db", "Running", 3, "",
        ))));
        store.apply_event(WatchEvent::Deleted(event(pod(
            "a",
            "old",
            "Terminating",
            0,
            "",
        ))));
        let counts = store.update(&mut sent).unwrap().counts.unwrap();
        assert_eq!(counts.statuses, BTreeMap::from([(Status::Ok, 2)]));
        assert_eq!(counts.problems, 0);

        store.apply_event(WatchEvent::Added(event(pod("b", "api", "Error", 1, ""))));
        let failing = Filter {
            status: Some(Status::Failing),
            ..Filter::default()
        };
        store.set_query(Sort::default(), failing).unwrap();
        assert_eq!(names(&store), ["b/api"]);
        // The filter box says the same as the chip.
        let typed = Filter {
            text: "status:failing".into(),
            ..Filter::default()
        };
        store.set_query(Sort::default(), typed).unwrap();
        assert_eq!(names(&store), ["b/api"]);
    }

    #[test]
    fn counts_the_values_of_the_facet_column_and_the_events_received() {
        let columns = json!([
            { "name": "Type", "type": "string", "priority": 0 },
            { "name": "Reason", "type": "string", "priority": 0 },
        ]);
        let warning = |name: &str, kind: &str| {
            json!({
                "cells": [kind, "BackOff"],
                "object": { "metadata": { "namespace": "a", "name": name, "uid": name } },
            })
        };
        let mut store = TableStore::new("Event", Vec::new());
        store.apply_page(table(json!({
            "kind": "Table",
            "columnDefinitions": columns,
            "rows": [warning("e1", "Warning"), warning("e2", "Normal")],
            "metadata": { "remainingItemCount": 40 },
        })));
        let mut sent = Sent::default();
        let window = store.window(0, 10, &mut sent);
        assert_eq!(window.remaining, 40);
        let counts = window.counts.unwrap();
        assert_eq!(
            counts.values,
            BTreeMap::from([("Normal".into(), 1), ("Warning".into(), 1)])
        );
        assert_eq!(counts.received, 2);

        // A repeated event counts as received again, and the last page ends the paging.
        store.apply_page(table(json!({
            "kind": "Table",
            "columnDefinitions": columns,
            "rows": [warning("e2", "Warning")],
        })));
        let window = store.update(&mut sent).unwrap();
        assert_eq!(window.remaining, 0);
        let counts = window.counts.unwrap();
        assert_eq!(counts.values, BTreeMap::from([("Warning".into(), 2)]));
        assert_eq!(counts.received, 3);
    }

    #[test]
    fn groups_rows_by_controller_in_the_order_of_their_first_row() {
        let mut store = TableStore::new("Pod", Vec::new());
        store.apply_page(page(vec![
            owned("a", "web-1", "Running", "ReplicaSet/web"),
            owned("a", "web-2", "CrashLoopBackOff", "ReplicaSet/web"),
            owned("a", "db-0", "Running", "StatefulSet/db"),
            owned("a", "debug", "Running", ""),
            owned("b", "web-1", "Running", "ReplicaSet/web"),
        ]));
        store
            .set_query(sorted("Status", false), Filter::default())
            .unwrap();
        store.set_grouping(grouped(&["a/ReplicaSet/web"]));
        assert_eq!(
            names(&store),
            [
                "[a/ReplicaSet/web]",
                "a/web-2",
                "a/web-1",
                "[a/StatefulSet/db]",
                "[a//]",
                "[b/ReplicaSet/web]"
            ]
        );

        let window = store.window(0, 1, &mut Sent::default());
        assert_eq!((window.total, window.count), (6, 5));
        let json = serde_json::to_value(&window.rows.unwrap()[0]).unwrap();
        assert_eq!(
            json,
            json!({ "group": {
                "key": "a/ReplicaSet/web", "namespace": "a", "kind": "ReplicaSet", "name": "web",
                "rows": 2, "problems": 1, "statuses": { "ok": 1, "fail": 1 }, "expanded": true,
            }})
        );

        store.set_grouping(None);
        assert_eq!(names(&store).len(), 5);
    }

    #[test]
    fn hides_completed_pods_and_counts_them() {
        let mut store = TableStore::new("Pod", Vec::new());
        store.apply_page(page(vec![
            owned("a", "job-1", "Completed", "Job/job"),
            owned("a", "job-2", "Error", "Job/job"),
            owned("a", "web", "Running", "ReplicaSet/web"),
        ]));
        let hide = |text: &str| Filter {
            text: text.into(),
            hide_completed: true,
            ..Filter::default()
        };
        store.set_query(Sort::default(), hide("")).unwrap();
        let mut sent = Sent::default();
        let window = store.window(0, 10, &mut sent);
        assert_eq!((window.count, window.hidden), (2, 1));
        assert_eq!(names(&store), ["a/job-2", "a/web"]);

        // Only the completed pods that pass the rest of the filter count.
        store.set_query(Sort::default(), hide("web")).unwrap();
        assert_eq!(store.window(0, 10, &mut sent).hidden, 0);
        store.set_query(Sort::default(), hide("")).unwrap();
        store.window(0, 10, &mut sent);

        store.apply_event(WatchEvent::Modified(event(owned(
            "a",
            "job-2",
            "Completed",
            "Job/job",
        ))));
        store.apply_event(WatchEvent::Added(event(owned(
            "a",
            "job-3",
            "Completed",
            "Job/job",
        ))));
        let update = store.update(&mut sent).unwrap();
        assert_eq!((update.count, update.hidden), (1, 3));
        store.apply_event(WatchEvent::Deleted(event(owned(
            "a",
            "job-1",
            "Completed",
            "Job/job",
        ))));
        assert_eq!(store.update(&mut sent).unwrap().hidden, 2);

        store.set_query(Sort::default(), Filter::default()).unwrap();
        let window = store.window(0, 10, &mut sent);
        assert_eq!((window.count, window.hidden), (3, 0));
    }

    #[test]
    fn sends_a_collapsed_group_again_when_one_of_its_rows_changes() {
        let mut store = TableStore::new("Pod", Vec::new());
        store.apply_page(page(vec![
            owned("a", "web-1", "Running", "ReplicaSet/web"),
            owned("a", "web-2", "Running", "ReplicaSet/web"),
        ]));
        store.set_grouping(grouped(&[]));
        let mut sent = Sent::default();
        store.window(0, 10, &mut sent);
        assert_eq!(store.update(&mut sent), None);

        store.apply_event(WatchEvent::Modified(event(owned(
            "a",
            "web-2",
            "OOMKilled",
            "ReplicaSet/web",
        ))));
        let update = store.update(&mut sent).unwrap();
        assert_eq!((update.total, update.count), (1, 2));
        let Entry::Group { group } = &update.rows.unwrap()[0] else {
            panic!("a row, not a group")
        };
        assert_eq!(group.problems, 1);

        // A removed row changes the group's count, not its latest rev.
        store.apply_event(WatchEvent::Deleted(event(owned(
            "a",
            "web-1",
            "Running",
            "ReplicaSet/web",
        ))));
        assert!(store.update(&mut sent).unwrap().rows.is_some());
    }

    #[test]
    fn sends_the_columns_when_they_arrive_after_the_window_was_requested() {
        let mut store = TableStore::default();
        let mut sent = Sent::default();
        assert_eq!(store.window(0, 50, &mut sent).columns, Some(&[][..]));

        store.apply_page(page(vec![pod("a", "web", "Running", 0, "")]));
        let update = store.update(&mut sent).unwrap();
        assert_eq!(
            (update.columns.unwrap().len(), update.rows.unwrap().len()),
            (5, 1)
        );
    }

    /// A core event row with its whole object, as the events watch sends it.
    pub(crate) fn event_row(name: &str, last_seen: &str) -> Value {
        json!({
            "cells": ["5m", "Warning", "Failed", format!("pod/{name}"), "boom"],
            "object": {
                "metadata": { "namespace": "a", "name": format!("{name}.1"), "uid": name, "creationTimestamp": "2026-01-01T00:00:00Z" },
                "involvedObject": { "apiVersion": "v1", "kind": "Pod", "namespace": "a", "name": name, "uid": "pod-uid" },
                "lastTimestamp": last_seen,
                "series": null,
            },
        })
    }

    #[test]
    fn keeps_the_involved_object_of_an_event_and_sorts_by_when_it_last_happened() {
        let mut store = TableStore::new("Event", Vec::new());
        let mut newer = event_row("newer", "");
        newer["object"]["eventTime"] = json!("2026-01-03T00:00:00.000001Z");
        let mut repeated = event_row("repeated", "2026-01-01T00:00:00Z");
        repeated["object"]["series"] =
            json!({ "count": 3, "lastObservedTime": "2026-01-04T00:00:00.000000Z" });
        store.apply_page(table(json!({
            "columnDefinitions": [
                { "name": "Last Seen", "type": "string", "priority": 0 },
                { "name": "Type", "type": "string", "priority": 0 },
                { "name": "Reason", "type": "string", "priority": 0 },
                { "name": "Object", "type": "string", "priority": 0 },
                { "name": "Message", "type": "string", "priority": 0 },
            ],
            "rows": [event_row("older", "2026-01-02T00:00:00Z"), newer, repeated],
        })));
        store
            .set_query(sorted("Last Seen", false), Filter::default())
            .unwrap();

        let window = store.window(0, 10, &mut Sent::default());
        let rows = window.rows.unwrap();
        assert_eq!(
            rows.iter()
                .map(|entry| row(entry).last_seen.as_str())
                .collect::<Vec<_>>(),
            [
                "2026-01-04T00:00:00.000000Z",
                "2026-01-03T00:00:00.000001Z",
                "2026-01-02T00:00:00Z"
            ]
        );
        let json = serde_json::to_value(&rows[2]).unwrap();
        assert_eq!(
            (&json["lastSeen"], &json["involved"]),
            (
                &json!("2026-01-02T00:00:00Z"),
                &json!({ "apiVersion": "v1", "kind": "Pod", "namespace": "a", "name": "older" })
            )
        );
        let pod = serde_json::to_value(sample().window(0, 1, &mut Sent::default()).rows).unwrap();
        assert!(
            pod[0].get("involved").is_none() && pod[0].get("lastSeen").is_none(),
            "other kinds send neither field"
        );
    }
}
