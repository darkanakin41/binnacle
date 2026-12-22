//! Pod logs: the pods a label selector matches, and one follow stream per pod into a capped buffer per stream.
//! A view follows at most `MAX_STREAMS` pods, as each stream holds an API connection, like kubectl
//! `--max-log-requests`.
use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::{AsyncBufReadExt, StreamExt};
use kube::Client;
use kube::api::ListParams;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ConnectError;
use crate::health::{Dates, Status, evaluate};
use crate::store::Column;
use crate::watch::table_request;

/// The streams a view follows unless the cluster settings raise it.
pub const DEFAULT_STREAMS: usize = 5;
/// The most streams a view may follow, whatever the settings say.
pub const MAX_STREAMS: usize = 20;
/// The lines kept per stream; older lines leave first.
pub const LINES_PER_STREAM: usize = 5000;
/// The bytes of text kept per stream, which long lines reach before `LINES_PER_STREAM`.
const BYTES_PER_STREAM: usize = 4 * 1024 * 1024;
/// Longer lines are cut, so one huge line cannot grow the buffer.
const MAX_LINE: usize = 16 * 1024;
const MAX_RETRY_DELAY: Duration = Duration::from_secs(30);

/// A pod a selector matches, as the stream picker lists it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LogPod {
    pub name: String,
    /// creationTimestamp, RFC 3339.
    pub created: String,
    pub node: String,
    pub status: Status,
    pub problem: bool,
}

/// How the picker orders the pods; the first ones are followed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Order {
    #[default]
    Newest,
    /// The unhealthy pods, then the newest.
    Problems,
}

/// The pods of `namespace` that `selector` (a label selector) matches, in `order`. Lists metadata only.
pub async fn pods(
    client: &Client,
    namespace: &str,
    selector: &str,
    order: Order,
) -> Result<Vec<LogPod>, ConnectError> {
    let list = kube::core::Request::new(format!("/api/v1/namespaces/{namespace}/pods"))
        .list(&ListParams::default().labels(selector))
        .map_err(kube::Error::BuildRequest)?;
    let uri = format!("{}&includeObject=Metadata", list.uri());
    let table: Value = client.request(table_request(&uri)).await?;
    let columns: Vec<Column> = serde_json::from_value(table["columnDefinitions"].clone())?;
    let node = columns.iter().position(|column| column.name == "Node");
    let mut pods: Vec<LogPod> = table["rows"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|row| {
            let cells = row["cells"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default();
            let meta = &row["object"]["metadata"];
            let health = evaluate("Pod", &columns, cells, &Dates::of(meta));
            let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
            LogPod {
                name: text(&meta["name"]),
                created: text(&meta["creationTimestamp"]),
                node: node
                    .and_then(|at| cells.get(at))
                    .map(text)
                    .unwrap_or_default(),
                status: health.status,
                problem: health.problem,
            }
        })
        .collect();
    sort(&mut pods, order);
    Ok(pods)
}

fn sort(pods: &mut [LogPod], order: Order) {
    // RFC 3339 times in UTC sort as text.
    pods.sort_by(|a, b| b.created.cmp(&a.created).then_with(|| a.name.cmp(&b.name)));
    if order == Order::Problems {
        pods.sort_by_key(|pod| !pod.problem);
    }
}

/// What a view asks of each stream.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogOptions {
    /// None for the only container of the pod.
    pub container: Option<String>,
    /// The last terminated container instead of the running one; it is not followed.
    pub previous: bool,
    /// The lines each stream starts with; None for the whole log.
    pub tail: Option<u32>,
    /// The pods followed at once: `DEFAULT_STREAMS` when None, `MAX_STREAMS` at most.
    pub max_streams: Option<usize>,
}

/// The level a line logs at, as far as its text tells; `Other` for info, debug or no level.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Level {
    #[default]
    Other,
    Warn,
    Error,
}

/// Which lines a view shows, and how.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogQuery {
    /// Only the lines at this level or above.
    pub level: Level,
    /// The lines that contain it, ignoring ASCII case, are matches; it keeps the other lines.
    pub search: String,
    /// The columns a wrapped line fills before the next row; 0 when lines do not wrap.
    pub cols: usize,
}

/// One line of a stream.
#[derive(Debug, Clone, PartialEq)]
struct Line {
    /// The arrival order across the streams of a view, which breaks ties between equal times.
    seq: u64,
    /// The time the container runtime stamped, RFC 3339 with 9 fraction digits so times sort as text.
    time: String,
    text: String,
}

/// A line's place in the merged order, with what counting the lines needs, so that it reads no text.
#[derive(Debug)]
struct Entry {
    seq: u64,
    stream: usize,
    /// The columns the text takes in a monospace font, see `columns`.
    width: usize,
    level: Level,
    /// The text contains the search of the index.
    hit: bool,
}

#[derive(Debug, Default)]
struct Stream {
    pod: String,
    lines: VecDeque<Line>,
    /// The bytes of text in `lines`.
    bytes: usize,
    /// Lines left the full buffer.
    dropped: bool,
    error: Option<String>,
    ended: bool,
    terminated: Option<Terminated>,
}

/// When the previous container of a pod ended, and how.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Terminated {
    /// RFC 3339.
    pub finished_at: String,
    pub exit_code: i64,
}

/// The lines of one view, a capped buffer per stream, read in windows of the merged lines sorted by time.
#[derive(Debug)]
pub struct LogStore {
    streams: Vec<Stream>,
    cap: usize,
    seq: u64,
    rev: u64,
    /// The lines of every stream sorted by time, as of the last `refresh`.
    index: Vec<Entry>,
    /// The `seq` of the last line received when the index was refreshed.
    indexed: u64,
    /// The search the hits of the index are for.
    search: String,
}

/// A line that contains the search: the `nth` of them from 0, which starts at `row`.
#[derive(Debug, PartialEq, Serialize)]
pub struct LogMatch {
    pub nth: usize,
    pub row: usize,
}

/// A line as the view shows it; `stream` indexes `LogWindow::streams`.
#[derive(Debug, PartialEq, Serialize)]
pub struct LogLine<'a> {
    /// The line's number among those the view received, which stays with it as older lines drop out of the buffer.
    pub seq: u64,
    pub stream: usize,
    pub time: &'a str,
    pub text: &'a str,
    pub level: Level,
    /// The rows the line takes, more than one when it wraps.
    pub rows: usize,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct StreamState<'a> {
    pub pod: &'a str,
    /// Why the last request failed; the stream retries.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<&'a str>,
    /// The stream reached the end of the log: the container stopped, or the previous container's log was read.
    pub ended: bool,
    /// The oldest lines received are gone: the stream reached its limit of lines or bytes.
    pub dropped: bool,
    /// How the previous container ended, for a view of its log.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminated: Option<&'a Terminated>,
}

/// The lines at the level, from `offset`, at most `limit` of them, of the `total` that are. The lines take `rows` rows
/// in all, and the first one starts at `row`.
#[derive(Debug, PartialEq, Serialize)]
pub struct LogWindow<'a> {
    pub total: usize,
    pub rows: usize,
    pub row: usize,
    /// The columns of the widest line, so the view scrolls sideways to the end of any line.
    pub width: usize,
    /// The lines that contain the search.
    pub matches: usize,
    /// The lines received since the view opened, counted on, unlike `total`, once the buffer is full.
    pub received: u64,
    pub offset: usize,
    pub lines: Vec<LogLine<'a>>,
    pub streams: Vec<StreamState<'a>>,
}

impl LogStore {
    pub fn new(pods: &[String], cap: usize) -> Self {
        Self {
            streams: pods
                .iter()
                .map(|pod| Stream {
                    pod: pod.clone(),
                    ..Stream::default()
                })
                .collect(),
            cap,
            seq: 0,
            rev: 0,
            index: Vec::new(),
            indexed: 0,
            search: String::new(),
        }
    }

    /// Counts the changes, so a view sends only when something changed.
    pub fn rev(&self) -> u64 {
        self.rev
    }

    /// Adds a line as the API sends it with `timestamps=true`: the time, a space, then the text.
    fn push(&mut self, stream: usize, raw: &str) {
        let (time, text) = raw.split_once(' ').unwrap_or(("", raw));
        let mut end = text.len().min(MAX_LINE);
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        let stream = &mut self.streams[stream];
        self.seq += 1;
        let text = &text[..end];
        stream.lines.push_back(Line {
            seq: self.seq,
            time: sortable_time(time),
            text: text.to_owned(),
        });
        stream.bytes += text.len();
        while stream.lines.len() > self.cap || stream.bytes > BYTES_PER_STREAM {
            let oldest = stream.lines.pop_front().expect("a line is over the limit");
            stream.bytes -= oldest.text.len();
            stream.dropped = true;
        }
        (stream.error, stream.ended) = (None, false);
        self.rev += 1;
    }

    fn set_state(&mut self, stream: usize, error: Option<String>, ended: bool) {
        let stream = &mut self.streams[stream];
        (stream.error, stream.ended) = (error, ended);
        self.rev += 1;
    }

    /// The time of the last line of `stream`, to resume after it.
    fn last_time(&self, stream: usize) -> Option<&str> {
        self.streams[stream]
            .lines
            .back()
            .map(|line| line.time.as_str())
    }

    /// Brings the index up to date: drops the lines that left their stream, and merges in the ones received since.
    fn refresh(&mut self, search: &str) {
        let Self { streams, index, .. } = self;
        let hit = |text: &str| !search.is_empty() && contains(text, search);
        let oldest: Vec<u64> = streams
            .iter()
            .map(|stream| stream.lines.front().map_or(0, |line| line.seq))
            .collect();
        index.retain(|entry| entry.seq >= oldest[entry.stream]);
        if self.search != search {
            for entry in index.iter_mut() {
                entry.hit = hit(&line_of(streams, entry).text);
            }
            self.search = search.to_owned();
        }
        let merged = index.len();
        for (at, stream) in streams.iter().enumerate() {
            let new = stream
                .lines
                .partition_point(|line| line.seq <= self.indexed);
            index.extend(stream.lines.range(new..).map(|line| Entry {
                seq: line.seq,
                stream: at,
                width: columns(&line.text),
                level: level_of(&line.text),
                hit: hit(&line.text),
            }));
        }
        self.indexed = self.seq;
        let by_time = |a: &Entry, b: &Entry| {
            (&line_of(streams, a).time, a.seq).cmp(&(&line_of(streams, b).time, b.seq))
        };
        index[merged..].sort_unstable_by(by_time);
        if let Some(first) = index.get(merged) {
            let from = index[..merged].partition_point(|entry| by_time(entry, first).is_lt());
            // Two sorted runs, which the stable sort merges in linear time; the unstable one would sort them again.
            index[from..].sort_by(by_time);
        }
    }

    /// The lines of the index at `query.level` or above, oldest first.
    fn matching(&self, query: &LogQuery) -> Vec<&Entry> {
        self.index
            .iter()
            .filter(|entry| entry.level >= query.level)
            .collect()
    }

    /// The window from the line that holds `row`, or the last `limit` lines when `row` is None.
    pub fn window(&mut self, row: Option<usize>, limit: usize, query: &LogQuery) -> LogWindow<'_> {
        self.refresh(&query.search);
        let lines = self.matching(query);
        let total = lines.len();
        let rows_of = |line: &&Entry| rows(line.width, query.cols);
        let offset = match row {
            None => total.saturating_sub(limit),
            Some(row) => {
                let mut end = 0;
                lines
                    .iter()
                    .position(|line| {
                        end += rows_of(line);
                        end > row
                    })
                    .unwrap_or(total)
            }
        };
        let shown = &lines[offset..(offset + limit).min(total)];
        LogWindow {
            total,
            rows: lines.iter().map(rows_of).sum(),
            row: lines[..offset].iter().map(rows_of).sum(),
            width: lines.iter().map(|line| line.width).max().unwrap_or(0),
            matches: lines.iter().filter(|line| line.hit).count(),
            received: self.seq,
            offset,
            lines: shown
                .iter()
                .map(|entry| {
                    let line = line_of(&self.streams, entry);
                    LogLine {
                        seq: entry.seq,
                        stream: entry.stream,
                        time: &line.time,
                        text: &line.text,
                        level: entry.level,
                        rows: rows_of(entry),
                    }
                })
                .collect(),
            streams: self.states(),
        }
    }

    /// The `nth` line that contains `query.search` among the lines `query` picks, counted back from the last when
    /// negative and around past either end; None when no line does.
    pub fn find(&mut self, query: &LogQuery, nth: i64) -> Option<LogMatch> {
        if query.search.is_empty() {
            return None;
        }
        self.refresh(&query.search);
        let mut row = 0;
        let starts: Vec<usize> = self
            .matching(query)
            .into_iter()
            .filter_map(|line| {
                let start = row;
                row += rows(line.width, query.cols);
                line.hit.then_some(start)
            })
            .collect();
        let nth = nth.rem_euclid(i64::try_from(starts.len()).ok().filter(|&n| n > 0)?) as usize;
        Some(LogMatch {
            nth,
            row: starts[nth],
        })
    }

    pub fn states(&self) -> Vec<StreamState<'_>> {
        self.streams
            .iter()
            .map(|stream| StreamState {
                pod: &stream.pod,
                error: stream.error.as_deref(),
                ended: stream.ended,
                dropped: stream.dropped,
                terminated: stream.terminated.as_ref(),
            })
            .collect()
    }

    /// The lines `query` picks as a file: one line each, prefixed with the time, and with the pod when the view
    /// follows several.
    pub fn text(&mut self, query: &LogQuery) -> String {
        self.refresh(&query.search);
        let several = self.streams.len() > 1;
        self.matching(query)
            .into_iter()
            .map(|entry| {
                let line = line_of(&self.streams, entry);
                match several {
                    true => format!(
                        "{} {} {}\n",
                        self.streams[entry.stream].pod, line.time, line.text
                    ),
                    false => format!("{} {}\n", line.time, line.text),
                }
            })
            .collect()
    }
}

/// The line of an entry. The lines of a stream are in the order of their `seq`.
fn line_of<'a>(streams: &'a [Stream], entry: &Entry) -> &'a Line {
    let lines = &streams[entry.stream].lines;
    &lines[lines.partition_point(|line| line.seq < entry.seq)]
}

/// The level of a line from a klog header such as `E0102 15:04:05.000000`, else from a logfmt `level=` or JSON
/// `"level":` field, else from one of the first words, such as `WARN` or `[error]`. Linear in the length of the line.
fn level_of(text: &str) -> Level {
    let bytes = text.as_bytes();
    if bytes.len() > 5 && bytes[1..5].iter().all(u8::is_ascii_digit) && bytes[5] == b' ' {
        match bytes[0] {
            b'E' | b'F' => return Level::Error,
            b'W' => return Level::Warn,
            b'I' => return Level::Other,
            _ => {}
        }
    }
    let mut from = 0;
    while let Some(at) = text[from..].find("level") {
        let at = from + at;
        from = at + "level".len();
        if at > 0 && (bytes[at - 1].is_ascii_alphanumeric() || bytes[at - 1] == b'_') {
            continue;
        }
        let Some(value) = text[from..]
            .trim_start_matches(['"', ' '])
            .strip_prefix(['=', ':'])
        else {
            continue;
        };
        let value = value.trim_start_matches(['"', ' ']);
        let end = value
            .find(|c: char| !c.is_ascii_alphabetic())
            .unwrap_or(value.len());
        return named(&value[..end]);
    }
    // A few words in, past a time or a thread name, as in `2026-01-02 15:04:05 [main] ERROR`.
    text.split_ascii_whitespace()
        .take(4)
        .map(|word| named(word.trim_matches(['[', ']', '(', ')', ':', ','])))
        .find(|level| *level != Level::Other)
        .unwrap_or_default()
}

fn named(word: &str) -> Level {
    let is = |names: &[&str]| names.iter().any(|name| word.eq_ignore_ascii_case(name));
    if is(&["error", "err", "fatal", "panic", "critical", "crit"]) {
        Level::Error
    } else if is(&["warn", "warning"]) {
        Level::Warn
    } else {
        Level::Other
    }
}

/// The columns `text` takes: a tab as 8, the most it advances, and any other character as 1.
/// shortcut: wide characters such as CJK count as 1, so such lines may need more room; count their width when users
/// read such logs.
fn columns(text: &str) -> usize {
    text.chars().map(|c| if c == '\t' { 8 } else { 1 }).sum()
}

/// Whether `text` contains `search`, ignoring ASCII case.
fn contains(text: &str, search: &str) -> bool {
    text.as_bytes()
        .windows(search.len())
        .any(|part| part.eq_ignore_ascii_case(search.as_bytes()))
}

/// The rows a line `width` columns wide takes when lines wrap at `cols` columns, or 1 when `cols` is 0.
fn rows(width: usize, cols: usize) -> usize {
    match cols {
        0 => 1,
        cols => width.div_ceil(cols).max(1),
    }
}

/// RFC 3339 with the fraction padded to 9 digits; the runtime trims trailing zeros, which breaks sorting as text.
fn sortable_time(time: &str) -> String {
    let Some(utc) = time.strip_suffix('Z') else {
        return time.to_owned();
    };
    let (seconds, fraction) = utc.split_once('.').unwrap_or((utc, ""));
    format!("{seconds}.{fraction:0<9}Z")
}

/// The streams of one view. Dropping it stops them.
pub struct LogStreams {
    pub store: Arc<Mutex<LogStore>>,
    /// The stream tasks still running; each holds or retries one API connection.
    pub live: Arc<AtomicUsize>,
    tasks: Vec<tokio::task::AbortHandle>,
}

impl LogStreams {
    /// Follows the first `options.max_streams` of `pods` in `namespace`. Call it inside the Tokio runtime.
    pub fn open(client: &Client, namespace: &str, pods: &[String], options: &LogOptions) -> Self {
        let max = options.max_streams.unwrap_or(DEFAULT_STREAMS);
        let pods = &pods[..pods.len().min(max.clamp(1, MAX_STREAMS))];
        let store = Arc::new(Mutex::new(LogStore::new(pods, LINES_PER_STREAM)));
        let live = Arc::new(AtomicUsize::new(0));
        let tasks = pods
            .iter()
            .enumerate()
            .map(|(stream, pod)| {
                let path = format!("/api/v1/namespaces/{namespace}/pods/{pod}/log");
                let running = Running::new(live.clone());
                let task = follow(client.clone(), path, options.clone(), store.clone(), stream);
                tokio::spawn(async move {
                    let _running = running;
                    task.await
                })
                .abort_handle()
            })
            .collect();
        Self { store, live, tasks }
    }
}

impl Drop for LogStreams {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

/// Counts a stream task while it runs; an aborted task drops it too.
struct Running(Arc<AtomicUsize>);

impl Running {
    fn new(live: Arc<AtomicUsize>) -> Self {
        live.fetch_add(1, Ordering::SeqCst);
        Self(live)
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Streams one pod's log into the store. A followed stream that fails or ends, as when the container has not started
/// yet or restarts, opens again after a growing delay, from the last line received. The log of a previous container
/// is read once.
async fn follow(
    client: Client,
    path: String,
    options: LogOptions,
    store: Arc<Mutex<LogStore>>,
    stream: usize,
) {
    if options.previous {
        let pod = path.trim_end_matches("/log");
        let request = http::Request::get(pod)
            .body(Vec::new())
            .expect("the path comes from a pod name");
        // Without it the view only lacks the end time; reading the log reports a failure.
        if let Ok(pod) = client.request::<Value>(request).await {
            let mut store = store.lock().unwrap();
            store.streams[stream].terminated = terminated(&pod, options.container.as_deref());
            store.rev += 1;
        }
    }
    let mut retry_delay = Duration::from_secs(1);
    loop {
        let since = store.lock().unwrap().last_time(stream).map(str::to_owned);
        let mut uri = format!(
            "{path}?timestamps=true&follow={}&previous={}",
            !options.previous, options.previous
        );
        if let Some(container) = &options.container {
            uri.push_str(&format!("&container={container}"));
        }
        match (&since, options.tail) {
            // The API returns the lines from that second on; the ones already kept are skipped below.
            (Some(since), _) => {
                if let Some(second) = since.get(..19) {
                    uri.push_str(&format!("&sinceTime={second}Z"));
                }
            }
            (None, Some(tail)) => uri.push_str(&format!("&tailLines={tail}")),
            (None, None) => {}
        }
        let request = http::Request::get(uri)
            .body(Vec::new())
            .expect("the path comes from a pod name");
        let error = match client.request_stream(request).await {
            Ok(body) => {
                let mut lines = std::pin::pin!(body.lines());
                let mut error = None;
                while let Some(line) = lines.next().await {
                    match line {
                        Ok(line) => {
                            let mut store = store.lock().unwrap();
                            let time = line.split(' ').next().map(sortable_time);
                            if since.is_none() || time.as_deref() > store.last_time(stream) {
                                store.push(stream, &line);
                                retry_delay = Duration::from_secs(1);
                            }
                        }
                        Err(failed) => {
                            error = Some(failed.to_string());
                            break;
                        }
                    }
                }
                error
            }
            Err(error) => Some(error.to_string()),
        };
        let ended = error.is_none();
        store.lock().unwrap().set_state(stream, error, ended);
        if options.previous && ended {
            return;
        }
        tokio::time::sleep(retry_delay).await;
        retry_delay = (retry_delay * 2).min(MAX_RETRY_DELAY);
    }
}

/// How the last terminated `container` of `pod` ended, or its first container's when None.
fn terminated(pod: &Value, container: Option<&str>) -> Option<Terminated> {
    let statuses = pod["status"]["containerStatuses"].as_array()?;
    let status = match container {
        Some(name) => statuses.iter().find(|status| status["name"] == name)?,
        None => statuses.first()?,
    };
    let last = &status["lastState"]["terminated"];
    Some(Terminated {
        finished_at: last["finishedAt"].as_str()?.to_owned(),
        exit_code: last["exitCode"].as_i64()?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn query(search: &str) -> LogQuery {
        LogQuery {
            search: search.into(),
            ..LogQuery::default()
        }
    }

    fn pod(name: &str, created: &str, problem: bool) -> LogPod {
        LogPod {
            name: name.into(),
            created: created.into(),
            node: String::new(),
            status: Status::Ok,
            problem,
        }
    }

    #[test]
    fn orders_the_pods_newest_or_problems_first() {
        let mut pods = vec![
            pod("old", "2026-01-01T00:00:00Z", false),
            pod("broken", "2026-01-02T00:00:00Z", true),
            pod("new", "2026-01-03T00:00:00Z", false),
        ];
        let names = |pods: &[LogPod]| pods.iter().map(|pod| pod.name.clone()).collect::<Vec<_>>();
        sort(&mut pods, Order::Newest);
        assert_eq!(names(&pods), ["new", "broken", "old"]);
        sort(&mut pods, Order::Problems);
        assert_eq!(names(&pods), ["broken", "new", "old"]);
    }

    #[test]
    fn keeps_the_last_lines_of_each_stream_and_merges_them_by_time() {
        let mut store = LogStore::new(&["a".into(), "b".into()], 2);
        store.push(0, "2026-01-01T00:00:01.5Z first a");
        store.push(0, "2026-01-01T00:00:03Z second a");
        store.push(0, "2026-01-01T00:00:04.25Z third a");
        // The runtime trims trailing zeros: .25 is after .125.
        store.push(1, "2026-01-01T00:00:04.125Z only b");

        let window = store.window(None, 10, &query(""));
        let texts: Vec<_> = window
            .lines
            .iter()
            .map(|line| (line.stream, line.text))
            .collect();
        assert_eq!(texts, [(0, "second a"), (1, "only b"), (0, "third a")]);
        let seqs: Vec<_> = window.lines.iter().map(|line| line.seq).collect();
        assert_eq!(seqs, [2, 4, 3]);
        assert_eq!(window.lines[1].time, "2026-01-01T00:00:04.125000000Z");
        assert_eq!(window.width, "second a".len());

        assert_eq!(store.window(None, 2, &query("")).offset, 1);
        assert_eq!(
            store.text(&query("")),
            "a 2026-01-01T00:00:03.000000000Z second a\n\
             b 2026-01-01T00:00:04.125000000Z only b\n\
             a 2026-01-01T00:00:04.250000000Z third a\n"
        );
        assert_eq!(store.window(None, 10, &query("")).received, 4);
    }

    #[test]
    fn keeps_a_stream_within_its_bytes_and_tells_that_lines_were_dropped() {
        let mut store = LogStore::new(&["a".into(), "b".into()], LINES_PER_STREAM);
        let fit = BYTES_PER_STREAM / MAX_LINE;
        let line = format!("2026-01-01T00:00:01Z {}", "x".repeat(MAX_LINE));
        store.push(1, "2026-01-01T00:00:00Z b");
        for _ in 0..fit {
            store.push(0, &line);
        }
        let state = |store: &LogStore| store.states().iter().map(|s| s.dropped).collect::<Vec<_>>();
        assert_eq!(store.window(None, 0, &query("")).total, fit + 1);
        assert_eq!(state(&store), [false, false]);

        store.push(0, &line);
        assert_eq!(state(&store), [true, false]);
        let window = store.window(Some(0), 2, &query(""));
        assert_eq!(window.total, fit + 1);
        let seqs: Vec<_> = window.lines.iter().map(|line| line.seq).collect();
        assert_eq!(seqs, [1, 3]);
        // Short lines take the room of one long line, not one for one.
        store.push(0, "2026-01-01T00:00:02Z y");
        store.push(0, "2026-01-01T00:00:02Z y");
        assert_eq!(store.window(None, 0, &query("")).total, fit + 2);
    }

    #[test]
    fn merges_new_lines_as_a_full_sort_and_search_would() {
        // A linear congruential generator, so a failure repeats.
        let mut state = 1u64;
        let mut random = |below: u64| {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
            (state >> 33) % below
        };
        let pods: Vec<String> = (0..4).map(|i| format!("p{i}")).collect();
        for _ in 0..12 {
            let mut store = LogStore::new(&pods, 1 + random(40) as usize);
            for step in 0..60 {
                // Up to more lines than a stream keeps, out of time order between and within the streams.
                for _ in 0..random(90) {
                    let second = (step + random(12)).min(59);
                    let level = ["info", "warn", "error"][random(3) as usize];
                    let pad = "é\t".repeat(random(30) as usize);
                    let raw = format!(
                        "2026-01-01T00:00:{second:02}.{}Z level={level} id={} {pad}",
                        random(3),
                        random(20)
                    );
                    // The first stream logs the most, and the last one seldom.
                    store.push(random(4).min(random(4)) as usize, &raw);
                }
                let query = LogQuery {
                    level: [Level::Other, Level::Warn, Level::Error][random(3) as usize],
                    search: ["", "ID=1", "warn", "absent"][random(4) as usize].into(),
                    cols: [0, 10, 40][random(3) as usize],
                };
                let mut lines: Vec<(String, u64, usize, String)> = Vec::new();
                for (at, stream) in store.streams.iter().enumerate() {
                    for line in &stream.lines {
                        if level_of(&line.text) >= query.level {
                            lines.push((line.time.clone(), line.seq, at, line.text.clone()));
                        }
                    }
                }
                lines.sort();
                let hit = |text: &str| !query.search.is_empty() && contains(text, &query.search);
                let mut starts = Vec::new();
                let mut end = 0;
                for (.., text) in &lines {
                    if hit(text) {
                        starts.push(end);
                    }
                    end += rows(columns(text), query.cols);
                }

                let window = store.window(Some(0), 10_000, &query);
                let shown: Vec<_> = window
                    .lines
                    .iter()
                    .map(|line| (line.time.into(), line.seq, line.stream, line.text.into()))
                    .collect();
                assert_eq!(shown, lines);
                assert_eq!((window.total, window.rows), (lines.len(), end));
                assert_eq!(window.matches, starts.len());
                let width = lines.iter().map(|(.., text)| columns(text)).max();
                assert_eq!(window.width, width.unwrap_or(0));
                let last = store.find(&query, -1).map(|found| found.row);
                assert_eq!(last, starts.last().copied());
            }
        }
    }

    #[test]
    fn cuts_long_lines_on_a_character_boundary() {
        let mut store = LogStore::new(&["a".into()], 1);
        store.push(0, &format!("2026-01-01T00:00:00Z {}", "é".repeat(MAX_LINE)));
        assert_eq!(
            store.window(None, 1, &query("")).lines[0].text.len(),
            MAX_LINE
        );
    }

    #[test]
    fn wraps_lines_into_rows_and_finds_the_line_of_a_row() {
        let mut store = LogStore::new(&["a".into()], 10);
        store.push(0, "2026-01-01T00:00:01Z aaaaaaaaaa");
        store.push(0, "2026-01-01T00:00:02Z bb");
        // A tab takes up to 8 columns.
        store.push(0, "2026-01-01T00:00:03Z c\td");
        let wrapped = LogQuery {
            cols: 4,
            ..LogQuery::default()
        };
        let mut at = |row| {
            let window = store.window(row, 10, &wrapped);
            (window.offset, window.row, window.rows)
        };
        assert_eq!(at(Some(0)), (0, 0, 7));
        assert_eq!(at(Some(2)), (0, 0, 7));
        assert_eq!(at(Some(3)), (1, 3, 7));
        assert_eq!(at(Some(4)), (2, 4, 7));
        assert_eq!(at(Some(100)), (3, 7, 7));
        let rows: Vec<_> = store
            .window(Some(0), 10, &wrapped)
            .lines
            .iter()
            .map(|line| line.rows)
            .collect();
        assert_eq!(rows, [3, 1, 3]);
        let last = store.window(None, 1, &wrapped);
        assert_eq!((last.offset, last.row), (2, 4));

        let unwrapped = store.window(Some(1), 10, &query(""));
        assert_eq!((unwrapped.offset, unwrapped.row, unwrapped.rows), (1, 1, 3));
    }

    #[test]
    fn reads_the_level_of_a_line() {
        let cases = [
            ("level=warning msg=\"Error while connecting\"", Level::Warn),
            ("time=x level=\"error\" msg=retry", Level::Error),
            ("level=info msg=\"error count 0\"", Level::Other),
            (
                "{\"ts\":1,\"level\":\"WARN\",\"msg\":\"slow\"}",
                Level::Warn,
            ),
            ("{\"level\": \"fatal\"}", Level::Error),
            (
                "E0102 15:04:05.000000       1 reflector.go:123] failed",
                Level::Error,
            ),
            (
                "W0102 15:04:05.000000       1 warnings.go:70] deprecated",
                Level::Warn,
            ),
            (
                "I0102 15:04:05.000000       1 main.go:1] error budget ok",
                Level::Other,
            ),
            ("WARN slow render id=88209 took 2.4s", Level::Warn),
            ("ERROR render failed id=88216", Level::Error),
            (
                "WARNING [chromadb] Collection has 186204 embeddings",
                Level::Warn,
            ),
            (
                "2026-01-02 15:04:05.123 [main] ERROR com.example.App - boom",
                Level::Error,
            ),
            ("[error] connect() failed", Level::Error),
            ("INFO:     Started server process [1]", Level::Other),
            (
                "10.0.100.1 - - \"GET /error HTTP/2.0\" 502 11 3ms",
                Level::Other,
            ),
            ("loglevel=error is not a level field", Level::Other),
            ("", Level::Other),
        ];
        for (text, level) in cases {
            assert_eq!(level_of(text), level, "{text}");
        }
    }

    #[test]
    fn keeps_the_lines_at_a_level_or_above() {
        let mut store = LogStore::new(&["a".into()], 10);
        store.push(0, "2026-01-01T00:00:01Z level=info msg=a");
        store.push(0, "2026-01-01T00:00:02Z level=warn msg=b");
        store.push(0, "2026-01-01T00:00:03Z level=error msg=c");
        let mut texts = |level| {
            let query = LogQuery {
                level,
                ..LogQuery::default()
            };
            let window = store.window(None, 10, &query);
            window
                .lines
                .iter()
                .map(|line| (line.level, line.text.to_owned()))
                .collect::<Vec<_>>()
        };
        assert_eq!(texts(Level::Other).len(), 3);
        assert_eq!(
            texts(Level::Warn),
            [
                (Level::Warn, "level=warn msg=b".into()),
                (Level::Error, "level=error msg=c".into())
            ]
        );
        assert_eq!(
            texts(Level::Error),
            [(Level::Error, "level=error msg=c".into())]
        );
    }

    #[test]
    fn counts_the_matches_of_the_search_and_finds_the_nth() {
        let mut store = LogStore::new(&["a".into()], 10);
        store.push(0, "2026-01-01T00:00:01Z GET /a 502");
        store.push(0, "2026-01-01T00:00:02Z GET /b 200");
        store.push(0, "2026-01-01T00:00:03Z level=error upstream 502");
        store.push(0, "2026-01-01T00:00:04Z get /c 502");
        let search = query("Get");
        let window = store.window(None, 10, &search);
        // The search keeps every line.
        assert_eq!((window.total, window.matches), (4, 3));
        let mut row = |nth| store.find(&search, nth).map(|found| (found.nth, found.row));
        assert_eq!(row(0), Some((0, 0)));
        assert_eq!(row(1), Some((1, 1)));
        assert_eq!(row(-1), Some((2, 3)));
        assert_eq!(row(3), Some((0, 0)));
        assert_eq!(row(-4), Some((2, 3)));
        let errors = LogQuery {
            level: Level::Error,
            search: "502".into(),
            ..LogQuery::default()
        };
        assert_eq!(store.window(None, 10, &errors).matches, 1);
        assert_eq!(store.find(&errors, 5).map(|found| found.row), Some(0));
        assert_eq!(store.find(&query("absent"), 0), None);
        assert_eq!(store.find(&query(""), 0), None);
    }

    #[test]
    fn reads_how_the_previous_container_ended() {
        let pod = serde_json::json!({"status": {"containerStatuses": [
            {"name": "sidecar", "lastState": {}},
            {"name": "web", "lastState": {"terminated": {"finishedAt": "2026-11-21T14:04:22Z", "exitCode": 137}}},
        ]}});
        let ended = Terminated {
            finished_at: "2026-11-21T14:04:22Z".into(),
            exit_code: 137,
        };
        assert_eq!(terminated(&pod, Some("web")), Some(ended));
        assert_eq!(terminated(&pod, None), None);
        assert_eq!(terminated(&pod, Some("absent")), None);
    }
}
