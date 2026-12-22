//! Benchmark, not product code: cargo run --release --example views_bench -- <pods>
//! Opens two views of one pod list through the watch manager, as two tabs of the app do, then sends events to both, and
//! prints one JSON object with the times, the heap the watch and the views keep, and the cost of an event. A process of
//! its own plays the API server on this computer, so its memory does not count and no cluster is needed.
use std::alloc::{GlobalAlloc, Layout, System};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use binnacle_kube::store::{Sent, TableStore};
use binnacle_kube::{Kubeconfig, Subscription, WatchManager, WatchSettings};
use k8s_openapi::api::core::v1::Pod;
use kube::core::ApiResource;
use serde_json::{Value, json};

const EVENTS: usize = 2000;
// The visible rows plus overscan of a list view.
const WINDOW: usize = 100;

struct CountingAlloc;
static ALLOCATED: AtomicU64 = AtomicU64::new(0);
static LIVE: AtomicU64 = AtomicU64::new(0);
static PEAK: AtomicU64 = AtomicU64::new(0);

unsafe impl GlobalAlloc for CountingAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let size = layout.size() as u64;
        ALLOCATED.fetch_add(size, Relaxed);
        PEAK.fetch_max(LIVE.fetch_add(size, Relaxed) + size, Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size() as u64, Relaxed);
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static GLOBAL: CountingAlloc = CountingAlloc;

fn live_mb() -> u64 {
    LIVE.load(Relaxed) / 1_000_000
}

/// Process CPU time (user + system) and peak RSS in MB.
fn usage() -> (Duration, u64) {
    let mut ru = unsafe { std::mem::zeroed::<libc::rusage>() };
    unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut ru) };
    let micros = |t: libc::timeval| t.tv_sec as u64 * 1_000_000 + t.tv_usec as u64;
    (
        Duration::from_micros(micros(ru.ru_utime) + micros(ru.ru_stime)),
        ru.ru_maxrss as u64 * 1024 / 1_000_000,
    )
}

/// The row of pod `i` as a list with `includeObject=Object` sends it, at `version`.
fn row(i: usize, version: usize) -> Value {
    let (name, uid) = (
        format!("web-{:05x}-{i:05}", i / 10),
        format!("00000000-0000-4000-8000-{i:012}"),
    );
    let node = format!("node-{:03}", i % 200);
    let ip = format!("10.{}.{}.{}", i >> 16, (i >> 8) & 255, i & 255);
    let time = "2026-12-01T08:00:00Z";
    let condition = |kind: &str| json!({ "type": kind, "status": "True", "lastProbeTime": null, "lastTransitionTime": time });
    let container = |name: &str| {
        json!({
            "name": name, "image": format!("registry.example.com/shop/{name}:1.42.0"), "imagePullPolicy": "IfNotPresent",
            "ports": [{ "name": "http", "containerPort": 8080, "protocol": "TCP" }],
            "env": (0..8).map(|n| json!({ "name": format!("SETTING_{n}"), "value": "a value of a usual length" })).collect::<Vec<_>>(),
            "resources": { "limits": { "cpu": "500m", "memory": "256Mi" }, "requests": { "cpu": "100m", "memory": "128Mi" } },
            "volumeMounts": [{ "name": "token", "readOnly": true, "mountPath": "/var/run/secrets/kubernetes.io/serviceaccount" }],
            "livenessProbe": { "httpGet": { "path": "/healthz", "port": "http", "scheme": "HTTP" }, "periodSeconds": 10 },
            "terminationMessagePath": "/dev/termination-log", "terminationMessagePolicy": "File",
        })
    };
    let status = |name: &str| {
        json!({
            "name": name, "ready": true, "started": true, "restartCount": 0, "image": format!("registry.example.com/shop/{name}:1.42.0"),
            "imageID": "registry.example.com/shop/web@sha256:0000000000000000000000000000000000000000000000000000000000000000",
            "containerID": "containerd://0000000000000000000000000000000000000000000000000000000000000000",
            "state": { "running": { "startedAt": time } }, "lastState": {},
        })
    };
    let fields = |names: &[&str]| {
        names
            .iter()
            .map(|name| (format!("f:{name}"), json!({ ".": {}, "f:value": {} })))
            .collect::<serde_json::Map<_, _>>()
    };
    json!({
        "cells": [name, "2/2", "Running", 0, "20d", ip, node, "<none>", "<none>"],
        "object": {
            "kind": "Pod", "apiVersion": "v1",
            "metadata": {
                "name": name, "generateName": format!("web-{:05x}-", i / 10), "namespace": format!("team-{:02}", i % 50),
                "uid": uid, "resourceVersion": version.to_string(), "creationTimestamp": time,
                "labels": {
                    "app.kubernetes.io/name": "web", "app.kubernetes.io/instance": "shop", "app.kubernetes.io/version": "1.42.0",
                    "app.kubernetes.io/component": "frontend", "pod-template-hash": format!("{:05x}", i / 10),
                },
                "annotations": { "checksum/config": "0000000000000000000000000000000000000000000000000000000000000000", "prometheus.io/scrape": "true" },
                "ownerReferences": [{
                    "apiVersion": "apps/v1", "kind": "ReplicaSet", "name": format!("web-{:05x}", i / 10),
                    "uid": "00000000-0000-4000-8000-000000000000", "controller": true, "blockOwnerDeletion": true,
                }],
                "managedFields": [
                    { "manager": "kube-controller-manager", "operation": "Update", "apiVersion": "v1", "time": time, "fieldsType": "FieldsV1",
                      "fieldsV1": fields(&["generateName", "labels", "ownerReferences", "containers", "dnsPolicy", "restartPolicy", "schedulerName", "volumes"]) },
                    { "manager": "kubelet", "operation": "Update", "apiVersion": "v1", "time": time, "fieldsType": "FieldsV1", "subresource": "status",
                      "fieldsV1": fields(&["conditions", "containerStatuses", "hostIP", "phase", "podIP", "podIPs", "startTime"]) },
                ],
            },
            "spec": {
                "containers": [container("web"), container("proxy")], "nodeName": node, "restartPolicy": "Always",
                "serviceAccountName": "web", "schedulerName": "default-scheduler", "securityContext": {},
                "tolerations": [{ "key": "node.kubernetes.io/not-ready", "operator": "Exists", "effect": "NoExecute", "tolerationSeconds": 300 }],
                "volumes": [{ "name": "token", "projected": { "defaultMode": 420, "sources": [{ "serviceAccountToken": { "expirationSeconds": 3607, "path": "token" } }] } }],
            },
            "status": {
                "phase": "Running", "hostIP": "10.0.0.1", "podIP": ip, "podIPs": [{ "ip": ip }], "startTime": time, "qosClass": "Burstable",
                "conditions": [condition("Initialized"), condition("Ready"), condition("ContainersReady"), condition("PodScheduled")],
                "containerStatuses": [status("web"), status("proxy")],
            },
        },
    })
}

fn columns() -> Value {
    let column = |name: &str, kind: &str, priority: u8| json!({ "name": name, "type": kind, "format": "", "description": "", "priority": priority });
    json!([
        column("Name", "string", 0),
        column("Ready", "string", 0),
        column("Status", "string", 0),
        column("Restarts", "string", 0),
        column("Age", "string", 0),
        column("IP", "string", 1),
        column("Node", "string", 1),
        column("Nominated Node", "string", 1),
        column("Readiness Gates", "string", 1),
    ])
}

/// Plays the API server for a list and a watch of `pods` pods, and prints its port. A request to /events sends EVENTS
/// changes to the open watch. The rows are made before, so the times are those of the client.
fn serve(pods: usize) -> anyhow::Result<()> {
    let rows: Arc<Vec<String>> = Arc::new((0..pods).map(|i| row(i, i).to_string()).collect());
    let listener = TcpListener::bind("127.0.0.1:0")?;
    println!("{}", listener.local_addr()?.port());
    let watch: Arc<Mutex<Option<TcpStream>>> = Arc::default();
    for stream in listener.incoming() {
        let (stream, watch, rows) = (stream?, watch.clone(), rows.clone());
        std::thread::spawn(move || answer(stream, &watch, &rows));
    }
    Ok(())
}

/// Answers one request; the end of the connection ends the body.
fn answer(
    mut stream: TcpStream,
    watch: &Mutex<Option<TcpStream>>,
    rows: &[String],
) -> std::io::Result<()> {
    let pods = rows.len();
    let mut lines = BufReader::new(stream.try_clone()?).lines();
    let request = lines.next().unwrap_or(Ok(String::new()))?;
    for line in lines {
        if line?.is_empty() {
            break;
        }
    }
    stream.write_all(
        b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n",
    )?;
    let parameter = |name: &str| {
        let value = request.split_once(&format!("{name}="))?.1;
        value.split(['&', ' ']).next()?.parse::<usize>().ok()
    };
    if request.contains("watch=true") {
        *watch.lock().unwrap() = Some(stream);
    } else if request.contains("/events") {
        let events = (0..EVENTS).map(|event| {
            let table = json!({ "kind": "Table", "apiVersion": "meta.k8s.io/v1", "metadata": {}, "columnDefinitions": null, "rows": [row(event * 7 % pods, pods + event)] });
            format!("{}\n", json!({ "type": "MODIFIED", "object": table }))
        });
        let events: String = events.collect();
        let mut watch = watch.lock().unwrap();
        watch
            .as_mut()
            .expect("a watch is open")
            .write_all(events.as_bytes())?;
    } else {
        let (from, limit) = (
            parameter("continue").unwrap_or(0),
            parameter("limit").unwrap_or(pods),
        );
        let to = (from + limit).min(pods);
        let mut metadata = json!({ "resourceVersion": pods.to_string() });
        if to < pods {
            metadata["continue"] = json!(to.to_string());
            metadata["remainingItemCount"] = json!(pods - to);
        }
        let (columns, rows) = (columns(), rows[from..to].join(","));
        let page = format!(
            r#"{{"kind":"Table","apiVersion":"meta.k8s.io/v1","metadata":{metadata},"columnDefinitions":{columns},"rows":[{rows}]}}"#
        );
        stream.write_all(page.as_bytes())?;
    }
    Ok(())
}

/// A list view: the rows its watch feeds, as src-tauri/src/table.rs keeps them.
struct View {
    store: TableStore,
    sent: Sent,
    watch: Subscription,
}

impl View {
    async fn open(manager: &WatchManager) -> anyhow::Result<Self> {
        let pods = ApiResource::erase::<Pod>(&());
        let watch = manager.subscribe("bench", &pods, None).await;
        Ok(Self {
            store: TableStore::new("Pod", Vec::new()),
            sent: Sent::default(),
            watch: watch.map_err(fail)?,
        })
    }

    /// Applies the next update, and makes the window the webview would get when `flush`.
    async fn next(&mut self, flush: bool) -> anyhow::Result<()> {
        let update = tokio::time::timeout(Duration::from_secs(60), self.watch.updates.recv());
        let update = update.await?.expect("the watch is running");
        self.store.apply_update(update).map_err(fail)?;
        if flush {
            let window = self.store.window(0, WINDOW, &mut self.sent);
            std::hint::black_box(serde_json::to_string(&window)?);
        }
        Ok(())
    }

    /// Applies the pages of the list, and returns the time to the first one and to the last one.
    async fn list(&mut self, pods: usize) -> anyhow::Result<(u64, u64)> {
        let start = Instant::now();
        self.next(true).await?;
        let first = start.elapsed();
        while self.store.total() < pods {
            self.next(true).await?;
        }
        Ok((first.as_millis() as u64, start.elapsed().as_millis() as u64))
    }
}

fn fail(error: binnacle_kube::ConnectError) -> anyhow::Error {
    anyhow::anyhow!("{error:?}")
}

async fn measure(pods: usize, port: &str) -> anyhow::Result<Value> {
    let kubeconfig: Kubeconfig = serde_json::from_value(json!({
        "clusters": [{ "name": "bench", "cluster": { "server": format!("http://127.0.0.1:{port}") } }],
        "contexts": [{ "name": "bench", "context": { "cluster": "bench", "user": "bench" } }],
        "users": [{ "name": "bench", "user": {} }],
    }))?;
    let manager = WatchManager::new(kubeconfig, Default::default(), WatchSettings::default());
    let client = manager.client("bench").await.map_err(fail)?;
    let (before, cpu) = (live_mb(), usage().0);

    let mut first = View::open(&manager).await?;
    let (first_rows, all_rows) = first.list(pods).await?;
    let list_cpu = usage().0 - cpu;
    let (kept, peak) = (live_mb() - before, PEAK.load(Relaxed) / 1_000_000 - before);

    let mut second = View::open(&manager).await?;
    let (_, joined) = second.list(pods).await?;
    let kept_by_both = live_mb() - before;

    // The watch request follows the last page.
    tokio::time::sleep(Duration::from_millis(500)).await;
    let (cpu, allocated) = (usage().0, ALLOCATED.load(Relaxed));
    let request = http::Request::get("/events").body(Vec::new())?;
    client.request_text(request).await?;
    for _ in 0..EVENTS {
        first.next(false).await?;
        second.next(false).await?;
    }
    let per_event = |total: u64| total / EVENTS as u64;
    Ok(json!({
        "pods": pods,
        "first_rows_ms": first_rows,
        "all_rows_ms": all_rows,
        "list_cpu_ms": list_cpu.as_millis() as u64,
        "kept_mb": kept,
        "peak_mb": peak,
        "second_view_ms": joined,
        "second_view_kept_mb": kept_by_both - kept,
        "cpu_us_per_event": per_event((usage().0 - cpu).as_micros() as u64),
        "alloc_bytes_per_event": per_event(ALLOCATED.load(Relaxed) - allocated),
        "peak_rss_mb": usage().1,
    }))
}

fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let pods = args[0].parse()?;
    if args.get(1).is_some_and(|arg| arg == "--serve") {
        return serve(pods);
    }
    let mut server = Command::new(std::env::current_exe()?)
        .args([&args[0], "--serve"])
        .stdout(Stdio::piped())
        .spawn()?;
    let mut port = String::new();
    BufReader::new(server.stdout.take().expect("piped")).read_line(&mut port)?;
    let report = tokio::runtime::Runtime::new()?.block_on(measure(pods, port.trim()));
    server.kill()?;
    server.wait()?;
    println!("{}", report?);
    Ok(())
}
