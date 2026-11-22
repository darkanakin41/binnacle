//! Benchmark, not product code:
//! KUBECONFIG=<file> cargo run --release --example table_bench -- <collection-path> [--watch-until-idle <seconds> | --grouped]
//! Lists the collection as Table pages (includeObject=Metadata), then optionally watches it, and prints one JSON object
//! with the time to the first rows and to all rows, and the CPU time and allocations per watch event.
//! Rows go through the app's store, and each page and each batch of watch events ends with the update the webview
//! would get. `--grouped` lists pods as the pod list does by owner, with the completed ones hidden.
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::time::{Duration, Instant};

use binnacle_kube::store::{Filter, Grouping, Sent, Sort, Table, TableStore};
use futures::TryStreamExt;
use kube::config::{KubeConfigOptions, Kubeconfig};
use kube::core::WatchEvent;
use kube::{Client, Config};
use serde_json::json;

const ACCEPT_TABLE: &str = "application/json;as=Table;g=meta.k8s.io;v=v1,application/json";
const PAGE_SIZE: usize = 500;
// The app batches watch events every 100 ms before they reach the webview.
const BATCH: Duration = Duration::from_millis(100);
// The visible rows plus overscan of a list view.
const WINDOW: usize = 100;

struct CountingAlloc;
static ALLOCATIONS: AtomicU64 = AtomicU64::new(0);
static ALLOCATED_BYTES: AtomicU64 = AtomicU64::new(0);

unsafe impl GlobalAlloc for CountingAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ALLOCATIONS.fetch_add(1, Relaxed);
        ALLOCATED_BYTES.fetch_add(layout.size() as u64, Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static GLOBAL: CountingAlloc = CountingAlloc;

/// Process CPU time (user + system) and peak RSS.
fn usage() -> (Duration, u64) {
    let mut ru = unsafe { std::mem::zeroed::<libc::rusage>() };
    unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut ru) };
    let micros = |t: libc::timeval| t.tv_sec as u64 * 1_000_000 + t.tv_usec as u64;
    (
        Duration::from_micros(micros(ru.ru_utime) + micros(ru.ru_stime)),
        ru.ru_maxrss as u64 * 1024,
    )
}

fn table_request(uri: &str) -> anyhow::Result<http::Request<Vec<u8>>> {
    Ok(http::Request::get(uri)
        .header(http::header::ACCEPT, ACCEPT_TABLE)
        .body(Vec::new())?)
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let path = &args[0];
    let watch_idle = (args.get(1).map(String::as_str) == Some("--watch-until-idle"))
        .then(|| args[2].parse().map(Duration::from_secs))
        .transpose()?;

    // An explicit kubeconfig keeps the bench off the user's own clusters.
    let kubeconfig = Kubeconfig::read_from(std::env::var("KUBECONFIG")?)?;
    let config = Config::from_custom_kubeconfig(kubeconfig, &KubeConfigOptions::default()).await?;
    let client = Client::try_from(config)?;
    // The PRD target is on a warm connection: open it before the clock starts.
    client.apiserver_version().await?;

    let grouped = args.get(1).map(String::as_str) == Some("--grouped");
    let mut store = TableStore::default();
    if grouped {
        store = TableStore::new("Pod", Vec::new());
        let hide_completed = Filter {
            hide_completed: true,
            ..Filter::default()
        };
        store
            .set_query(
                Sort {
                    column: "Status".into(),
                    descending: false,
                },
                hide_completed,
            )
            .map_err(anyhow::Error::msg)?;
        store.set_grouping(Some(Grouping::default()));
    }
    let mut sent = Sent::default();
    store.window(0, WINDOW, &mut sent);
    let allocated = ALLOCATED_BYTES.load(Relaxed);
    let start = Instant::now();
    let mut first_rows = None;
    let mut next = String::new();
    let resource_version = loop {
        let uri = format!("{path}?limit={PAGE_SIZE}&includeObject=Metadata&continue={next}");
        let mut page: Table = client.request(table_request(&uri)?).await?;
        next = std::mem::take(&mut page.metadata.next);
        let resource_version = std::mem::take(&mut page.metadata.resource_version);
        store.apply_page(page);
        if let Some(update) = store.update(&mut sent) {
            std::hint::black_box(serde_json::to_string(&update)?);
        }
        first_rows.get_or_insert(start.elapsed());
        if next.is_empty() {
            break resource_version;
        }
    };
    let all_rows = start.elapsed();
    let ms = |d: Duration| d.as_millis() as u64;
    let mut report = json!({
        "rows": store.total(),
        "first_rows_ms": ms(first_rows.unwrap_or_default()),
        "all_rows_ms": ms(all_rows),
        "list_alloc_mb": (ALLOCATED_BYTES.load(Relaxed) - allocated) / 1_000_000,
    });

    if let Some(idle) = watch_idle {
        let uri = format!(
            "{path}?watch=true&allowWatchBookmarks=true&includeObject=Metadata&resourceVersion={resource_version}"
        );
        let mut events = Box::pin(client.request_events::<Table>(table_request(&uri)?).await?);
        eprintln!("watching");
        let (mut events_seen, mut batches, mut batch_end) = (0u64, 0u64, Instant::now());
        store.window(0, WINDOW, &mut sent);
        let snapshot = || {
            (
                usage().0,
                ALLOCATIONS.load(Relaxed),
                ALLOCATED_BYTES.load(Relaxed),
            )
        };
        let (before, mut after) = (snapshot(), snapshot());
        // The first event waits for the rollout to start; later ones end the watch once it has been quiet.
        let mut wait = Duration::from_secs(120);
        while let Ok(event) = tokio::time::timeout(wait, events.try_next()).await {
            match event? {
                Some(WatchEvent::Bookmark(_)) => continue,
                Some(WatchEvent::Error(e)) => anyhow::bail!("watch error: {e:?}"),
                Some(event) => store.apply_event(event),
                None => break,
            }
            events_seen += 1;
            let now = Instant::now();
            if now >= batch_end {
                batches += 1;
                batch_end = now + BATCH;
                // What the app sends on the view's channel.
                if let Some(update) = store.update(&mut sent) {
                    std::hint::black_box(serde_json::to_string(&update)?);
                }
            }
            after = snapshot();
            wait = idle;
        }
        let per_event = |total: u64| total / events_seen.max(1);
        report["events"] = json!(events_seen);
        report["batches"] = json!(batches);
        report["cpu_us_per_event"] = json!(per_event((after.0 - before.0).as_micros() as u64));
        report["allocs_per_event"] = json!(per_event(after.1 - before.1));
        report["alloc_bytes_per_event"] = json!(per_event(after.2 - before.2));
    }

    report["peak_rss_mb"] = json!(usage().1 / 1_000_000);
    println!("{report}");
    Ok(())
}
