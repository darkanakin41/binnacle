use std::collections::HashMap;
use std::sync::Mutex;

use binnacle_kube::identity::Identity;
use binnacle_kube::provenance::Rule;
use binnacle_kube::snapshot::{Probe, Snapshot};
use binnacle_kube::{
    ClusterEntry, ConnectError, ConnectionOverride, Impersonation, Kubeconfig, Kubeconfigs,
    RefusedFile, WatchCounts, WatchManager,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

mod access;
mod argocd;
mod files;
mod follow;
pub mod forward;
mod helm;
pub mod logs;
mod promql;
mod secrets;
pub mod shell;
pub mod table;
mod updates;

#[derive(Serialize)]
struct HomeCluster {
    #[serde(flatten)]
    entry: ClusterEntry,
    snapshot: Option<Snapshot>,
}

/// The snapshot of each context the user opened, kept in `snapshots.json` in the app config directory.
struct Snapshots(Mutex<HashMap<String, Snapshot>>);

impl Snapshots {
    fn update(
        &self,
        app: &tauri::AppHandle,
        context: &str,
        change: impl FnOnce(&mut HashMap<String, Snapshot>),
    ) -> Result<(), ConnectError> {
        let mut all = self.0.lock().unwrap();
        change(&mut all);
        write_json(app, SNAPSHOTS_FILE, &*all).map_err(|message| ConnectError::Failed {
            message: format!("{context} answered, but its snapshot was not saved: {message}"),
        })
    }
}

const SNAPSHOTS_FILE: &str = "snapshots.json";
const KUBECONFIGS_FILE: &str = "kubeconfigs.json";
const FAVOURITES_FILE: &str = "favourites.json";
const CLUSTERS_FILE: &str = "clusters.json";

/// A JSON file in the app config directory, or the default before the first write.
fn read_json<T: DeserializeOwned + Default>(
    app: &tauri::AppHandle,
    name: &str,
) -> Result<T, String> {
    match load_config(app, name)? {
        serde_json::Value::Null => Ok(T::default()),
        value => serde_json::from_value(value).map_err(|e| format!("{name}: {e}")),
    }
}

fn write_json(app: &tauri::AppHandle, name: &str, value: &impl Serialize) -> Result<(), String> {
    save_config(
        app,
        name,
        &serde_json::to_value(value).map_err(|e| e.to_string())?,
    )
}

/// The kubeconfig kubectl reads, then the files the user added on Home. The app never writes any of them.
fn kubeconfigs(app: &tauri::AppHandle) -> Result<Kubeconfigs, String> {
    let added: Vec<String> = read_json(app, KUBECONFIGS_FILE)?;
    Kubeconfigs::read(&added).map_err(|e| e.to_string())
}

fn kubeconfig(app: &tauri::AppHandle) -> Result<Kubeconfig, String> {
    kubeconfigs(app).map(|all| all.merged)
}

/// The contexts of the kubeconfig kubectl reads (honouring KUBECONFIG) and of the added files, each with its snapshot.
/// The clients connect with the kubeconfig listed here from then on.
#[tauri::command]
fn list_clusters(
    app: tauri::AppHandle,
    watches: State<WatchManager>,
    snapshots: State<Snapshots>,
) -> Result<Vec<HomeCluster>, String> {
    let all = kubeconfigs(&app)?;
    let entries = all.entries();
    watches.set_kubeconfig(all.merged);
    let snapshots = snapshots.0.lock().unwrap();
    Ok(entries
        .into_iter()
        .map(|entry| HomeCluster {
            snapshot: snapshots.get(&entry.context).cloned(),
            entry,
        })
        .collect())
}

/// The added files whose contexts Home does not list, and why.
#[tauri::command]
fn refused_kubeconfigs(app: tauri::AppHandle) -> Result<Vec<RefusedFile>, String> {
    kubeconfigs(&app).map(|all| all.refused)
}

/// Connects to a context with the kubeconfig files as they are now, and saves its snapshot. The views share its client.
/// After a failed connection, calling it again runs the exec plugin again.
#[tauri::command]
async fn connect_cluster(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    snapshots: State<'_, Snapshots>,
    reviews: State<'_, access::Reviews>,
    context: String,
) -> Result<Snapshot, ConnectError> {
    reviews.forget(&context);
    let overrides = connection_override(&app, &context)?;
    let kubeconfig = kubeconfig(&app).map_err(|message| ConnectError::Failed { message })?;
    watches.set_kubeconfig(kubeconfig);
    watches.set_override(&context, overrides);
    let client = watches.client(&context).await?;
    let snapshot = match binnacle_kube::snapshot::snapshot(&client).await {
        Ok(snapshot) => snapshot,
        Err(error) => {
            watches.forget_client(&context);
            return Err(error);
        }
    };
    snapshots.update(&app, &context, |all| {
        all.insert(context.clone(), snapshot.clone());
    })?;
    Ok(snapshot)
}

/// Asks a context the user opened before for its version and node readiness, and keeps them in its snapshot.
#[tauri::command]
async fn probe_cluster(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    snapshots: State<'_, Snapshots>,
    context: String,
) -> Result<Probe, ConnectError> {
    let mut asked_in = None;
    loop {
        let (epoch, client) = watches.newer_epoch_client(&context, &mut asked_in).await?;
        let probe = binnacle_kube::snapshot::probe(&client).await?;
        let mut current = false;
        snapshots.update(&app, &context, |all| {
            // Compared and kept under the snapshots lock, so no probe of the old identity is kept once the epoch moved on.
            current = watches.identity_epoch(&context) == epoch;
            if current && let Some(snapshot) = all.get_mut(&context) {
                snapshot.probe = probe.clone();
            }
        })?;
        if current {
            return Ok(probe);
        }
    }
}

/// Has the failed watches of a context try again now.
#[tauri::command]
fn retry_cluster(watches: State<'_, WatchManager>, context: String) {
    watches.retry(&context);
}

/// What signing in to a context runs: the token command of its exec plugin, and the login command when the app knows it.
#[derive(serde::Serialize)]
struct SignIn {
    exec: Option<String>,
    login: Option<String>,
}

#[tauri::command]
fn sign_in_commands(app: tauri::AppHandle, context: String) -> Result<SignIn, String> {
    let kubeconfig = kubeconfig(&app)?;
    Ok(SignIn {
        exec: binnacle_kube::exec_command(&kubeconfig, &context),
        login: binnacle_kube::login_command(&kubeconfig, &context).map(|words| words.join(" ")),
    })
}

/// Signs the user of a context in again with the login command of its exec plugin, when the app knows it, then has
/// the watches of the context try again, which runs the plugin again.
#[tauri::command]
async fn relogin(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
) -> Result<(), ConnectError> {
    let kubeconfig = kubeconfig(&app).map_err(|message| ConnectError::Failed { message })?;
    if let Some(login) = binnacle_kube::login_command(&kubeconfig, &context) {
        let shown = login.join(" ");
        // The login opens the browser itself and returns once the user signed in, so it may take minutes.
        let output = tauri::async_runtime::spawn_blocking(move || {
            std::process::Command::new(&login[0])
                .args(&login[1..])
                .stdin(std::process::Stdio::null())
                .output()
        })
        .await??;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            return Err(ConnectError::Login {
                message: if stderr.is_empty() {
                    format!("{shown} exited with {}", output.status)
                } else {
                    stderr
                },
            });
        }
        watches.forget_client(&context);
    }
    watches.retry(&context);
    Ok(())
}

/// What adding a kubeconfig brings in, for the user to confirm: its commands run once one of its contexts connects.
#[derive(Debug, PartialEq, Serialize)]
struct KubeconfigReview {
    contexts: Vec<String>,
    commands: Vec<UserCommand>,
}

#[derive(Debug, PartialEq, Serialize)]
struct UserCommand {
    user: String,
    command: String,
}

/// The contexts of `config`, and in full every command its users run to sign in.
fn review(config: &Kubeconfig) -> KubeconfigReview {
    let contexts = config.contexts.iter().map(|named| named.name.clone());
    let users = config.auth_infos.iter().filter_map(|named| {
        let user = named.auth_info.as_ref()?;
        Some(login_commands(user).map(|command| UserCommand {
            user: named.name.clone(),
            command,
        }))
    });
    KubeconfigReview {
        contexts: contexts.collect(),
        commands: users.flatten().collect(),
    }
}

/// The command line of the exec plugin of `user`, with its environment, and of its legacy gcp auth provider, which can
/// name a command too.
fn login_commands(user: &binnacle_kube::AuthInfo) -> impl Iterator<Item = String> {
    let exec = user.exec.as_ref().map(|exec| {
        let env = exec.env.iter().flatten().map(|variable| {
            let part = |key: &str| shown(variable.get(key).map_or("", String::as_str));
            format!("{}={}", part("name"), part("value"))
        });
        let command = exec.command.iter().chain(exec.args.iter().flatten());
        env.chain(command.map(|word| shown(word)))
            .collect::<Vec<_>>()
    });
    let provider = user.auth_provider.as_ref().and_then(|provider| {
        let args = provider.config.get("cmd-args").map_or("", String::as_str);
        let command = provider.config.get("cmd-path")?;
        Some(
            std::iter::once(command.as_str())
                .chain(args.split_whitespace())
                .map(shown)
                .collect(),
        )
    });
    exec.into_iter()
        .chain(provider)
        .map(|words| words.join(" "))
}

/// A word of a command line: quoted unless plain, its invisible characters escaped, so nothing in it can hide.
fn shown(word: &str) -> String {
    let plain = |c: char| c.is_ascii_alphanumeric() || "-_./:=@%+,".contains(c);
    if !word.is_empty() && word.chars().all(plain) {
        word.to_owned()
    } else {
        format!("{word:?}")
    }
}

#[derive(Serialize)]
struct PickedKubeconfig {
    path: String,
    #[serde(flatten)]
    review: KubeconfigReview,
}

/// Asks the user for a kubeconfig file, which `add_kubeconfig` adds once they confirm it; None when they cancel.
#[tauri::command]
async fn pick_kubeconfig(app: tauri::AppHandle) -> Result<Option<PickedKubeconfig>, String> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Add from kubeconfig")
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    let config = Kubeconfig::read_from(&path).map_err(|e| e.to_string())?;
    Ok(Some(PickedKubeconfig {
        path: path.to_string_lossy().into_owned(),
        review: review(&config),
    }))
}

/// Adds the kubeconfig file at `path` to `kubeconfigs.json`. The app keeps the path only and never writes the file.
#[tauri::command]
fn add_kubeconfig(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    path: String,
) -> Result<(), String> {
    let config = Kubeconfig::read_from(&path).map_err(|e| e.to_string())?;
    let mut added: Vec<String> = read_json(&app, KUBECONFIGS_FILE)?;
    let mut all = kubeconfigs(&app)?;
    if !added.contains(&path) {
        all.add(&path, config)?;
        added.push(path);
        write_json(&app, KUBECONFIGS_FILE, &added)?;
    } else if let Some(refused) = all.refused.iter().find(|refused| refused.path == path) {
        return Err(refused.reason.clone());
    }
    watches.set_kubeconfig(all.merged);
    Ok(())
}

/// A pasted kubeconfig, or why it is not one.
fn pasted_kubeconfig(text: &str) -> Result<Kubeconfig, String> {
    let config = Kubeconfig::from_yaml(text).map_err(|e| format!("Not a kubeconfig: {e}"))?;
    if config.contexts.is_empty() {
        return Err("Not a kubeconfig: it has no context.".into());
    }
    Ok(config)
}

/// What a pasted kubeconfig would add, so the user confirms before anything is written.
#[tauri::command]
fn check_kubeconfig(app: tauri::AppHandle, text: String) -> Result<KubeconfigReview, String> {
    let config = pasted_kubeconfig(&text)?;
    let review = review(&config);
    kubeconfigs(&app)?.add("", config)?;
    Ok(review)
}

/// Writes a pasted kubeconfig to a new file in the app config directory, readable by the user only, then adds it as a
/// chosen file is. It never writes ~/.kube/config or any file the user added.
#[tauri::command]
fn add_pasted_kubeconfig(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    text: String,
) -> Result<String, String> {
    let config = pasted_kubeconfig(&text)?;
    let mut all = kubeconfigs(&app)?;
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("kubeconfigs");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis();
    let path = dir.join(format!("pasted-{millis}.yaml"));
    all.add(&path.to_string_lossy(), config)?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    std::io::Write::write_all(
        &mut options.open(&path).map_err(|e| e.to_string())?,
        text.as_bytes(),
    )
    .map_err(|e| e.to_string())?;
    let path = path.to_string_lossy().into_owned();
    let mut added: Vec<String> = read_json(&app, KUBECONFIGS_FILE)?;
    added.push(path.clone());
    write_json(&app, KUBECONFIGS_FILE, &added)?;
    watches.set_kubeconfig(all.merged);
    Ok(path)
}

/// The contexts the user pinned on Home, from `favourites.json` in the app config directory.
#[tauri::command]
fn load_favourites(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    read_json(&app, FAVOURITES_FILE)
}

/// Not async, so it runs on the main thread and saves land in the order the webview sends them.
#[tauri::command]
fn save_favourites(app: tauri::AppHandle, favourites: Vec<String>) -> Result<(), String> {
    write_json(&app, FAVOURITES_FILE, &favourites)
}

/// The kinds of a context the sidebar shows: the ones it serves with list and watch, each locked when RBAC denies the
/// user a list in `namespace`, else the namespace of the context, which a namespaced kind names.
#[tauri::command]
async fn sidebar_kinds(
    watches: State<'_, WatchManager>,
    reviews: State<'_, access::Reviews>,
    context: String,
    namespace: Option<String>,
) -> Result<Vec<serde_json::Value>, ConnectError> {
    let namespace = match namespace {
        Some(namespace) => namespace,
        None => watches
            .client(&context)
            .await?
            .default_namespace()
            .to_string(),
    };
    let kinds = watches.kinds(&context).await?;
    let rules = reviews.rules(&watches, &context, &namespace).await?;
    Ok(kinds
        .iter()
        .map(|kind| {
            let resource = &kind.resource;
            serde_json::json!({
                "group": resource.group,
                "kind": resource.kind,
                "plural": resource.plural,
                "namespace": kind.namespaced.then_some(&namespace),
                "locked": !rules.allows("list", &resource.group, &resource.plural),
            })
        })
        .collect())
}

/// The sidebar badges of a context in every namespace and when they were counted: those of its snapshot, or with
/// `recount`, counted again and kept in its snapshot, so the sidebar and Home agree.
#[tauri::command]
async fn sidebar_problems(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    snapshots: State<'_, Snapshots>,
    context: String,
    recount: bool,
) -> Result<serde_json::Value, ConnectError> {
    if recount {
        let problems = binnacle_kube::snapshot::problems(&watches.client(&context).await?).await?;
        let at = binnacle_kube::snapshot::now_ms();
        snapshots.update(&app, &context, |all| {
            if let Some(snapshot) = all.get_mut(&context) {
                snapshot.set_problems(problems, at);
            }
        })?;
    }
    let all = snapshots.0.lock().unwrap();
    let snapshot = all.get(&context);
    Ok(serde_json::json!({
        "problems": snapshot.map(|snapshot| &snapshot.problems),
        "at": snapshot.map(Snapshot::problems_at),
    }))
}

/// Who a context acts as now, for the As picker of the context bar.
#[tauri::command]
async fn cluster_identity(
    watches: State<'_, WatchManager>,
    context: String,
) -> Result<Identity, ConnectError> {
    watches.identity(&context).await
}

/// Has every request, watch and access review of a context act as `impersonation`, or as the kubeconfig user for none.
/// Never saved. When the cluster refuses the impersonation, the context keeps its identity and this says why.
#[tauri::command]
async fn impersonate(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    reviews: State<'_, access::Reviews>,
    context: String,
    impersonation: Option<Impersonation>,
) -> Result<Identity, ConnectError> {
    let identity = watches.impersonate(&context, impersonation).await?;
    reviews.forget(&context);
    forward::restart(&app, &context).await;
    Ok(identity)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClusterStatus {
    #[serde(flatten)]
    counts: WatchCounts,
    /// None when the API server did not answer.
    latency_ms: Option<u64>,
}

/// The watches of a context open now and the rows they hold, and how long the API server takes to answer, for the
/// context bar.
#[tauri::command]
async fn cluster_status(
    watches: State<'_, WatchManager>,
    context: String,
) -> Result<ClusterStatus, ConnectError> {
    let counts = watches.counts(&context);
    let client = watches.client(&context).await?;
    let start = std::time::Instant::now();
    let reached = client.apiserver_version().await.is_ok();
    Ok(ClusterStatus {
        counts,
        latency_ms: reached.then(|| start.elapsed().as_millis() as u64),
    })
}

/// The namespaces of a context, for the namespace picker.
#[tauri::command]
async fn list_namespaces(
    watches: State<'_, WatchManager>,
    context: String,
) -> Result<Vec<String>, ConnectError> {
    binnacle_kube::search::namespaces(&watches.client(&context).await?).await
}

/// The objects of a context whose name contains `text`, for the command palette. `kinds` are "<API group>/<Kind>"
/// ids; the ones the context does not serve are skipped.
#[tauri::command]
async fn search_resources(
    watches: State<'_, WatchManager>,
    context: String,
    kinds: Vec<String>,
    namespace: Option<String>,
    text: String,
) -> Result<Vec<binnacle_kube::search::Found>, ConnectError> {
    let client = watches.client(&context).await?;
    let wanted: Vec<_> = watches
        .kinds(&context)
        .await?
        .iter()
        .filter(|kind| kinds.contains(&format!("{}/{}", kind.resource.group, kind.resource.kind)))
        .cloned()
        .collect();
    binnacle_kube::search::find(&client, &wanted, namespace.as_deref(), &text, 50).await
}

/// The object `name` of the `group`/`kind` of a context, with its events, for its detail. `namespace` is empty for a
/// cluster-scoped kind.
#[tauri::command]
async fn resource_detail(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    group: String,
    kind: String,
    namespace: String,
    name: String,
) -> Result<binnacle_kube::detail::Detail, ConnectError> {
    let client = watches.client(&context).await?;
    let served = served(&watches, &context, &group, &kind).await?;
    let rules = provenance_rules(&app, &context)?;
    binnacle_kube::detail::read(&client, &served, &namespace, &name, &rules).await
}

/// The path a request takes through the object `name`, for its Relations tab: one list of objects per step, owners first.
#[tauri::command]
async fn resource_relations(
    watches: State<'_, WatchManager>,
    context: String,
    group: String,
    kind: String,
    namespace: String,
    name: String,
) -> Result<Vec<Vec<binnacle_kube::relations::Node>>, ConnectError> {
    let client = watches.client(&context).await?;
    binnacle_kube::relations::read(&client, &namespace, &group, &kind, &name).await
}

/// The revisions of the Deployment `name`, newest first, for its Revisions tab.
#[tauri::command]
async fn deployment_revisions(
    watches: State<'_, WatchManager>,
    context: String,
    namespace: String,
    name: String,
) -> Result<Vec<binnacle_kube::revisions::Revision>, ConnectError> {
    let client = watches.client(&context).await?;
    binnacle_kube::revisions::revisions(&client, &namespace, &name).await
}

/// The rollouts of a workload, oldest first, for the marks on the charts of its pods and autoscaler.
#[tauri::command]
async fn workload_rollouts(
    watches: State<'_, WatchManager>,
    context: String,
    kind: String,
    namespace: String,
    name: String,
) -> Result<Vec<binnacle_kube::revisions::Rollout>, ConnectError> {
    let client = watches.client(&context).await?;
    binnacle_kube::revisions::rollouts(&client, &kind, &namespace, &name).await
}

/// Where the environment variables and mounted files of the pod `name`, or of the pods of a workload, come from, for its
/// Config tab, without any value.
#[tauri::command]
async fn config_origins(
    watches: State<'_, WatchManager>,
    context: String,
    kind: String,
    namespace: String,
    name: String,
) -> Result<binnacle_kube::origins::Origins, ConnectError> {
    let client = watches.client(&context).await?;
    binnacle_kube::origins::read(&client, &kind, &namespace, &name).await
}

/// The current CPU and memory use of the node `name`, or of the pod `name` in `namespace` on `node`, for its Metrics
/// tab, which asks again for each sample.
#[tauri::command]
async fn resource_metrics(
    watches: State<'_, WatchManager>,
    context: String,
    kind: String,
    namespace: String,
    name: String,
    node: String,
) -> Result<binnacle_kube::metrics::Metrics, ConnectError> {
    let client = watches.client(&context).await?;
    if kind == "Node" {
        binnacle_kube::metrics::node(&client, &name).await
    } else {
        binnacle_kube::metrics::pod(&client, &namespace, &name, &node).await
    }
}

/// The hard eviction thresholds of the kubelet of `node`, for the reference lines of its Metrics tab.
#[tauri::command]
async fn kubelet_eviction(
    watches: State<'_, WatchManager>,
    context: String,
    node: String,
) -> Result<std::collections::BTreeMap<String, String>, ConnectError> {
    let client = watches.client(&context).await?;
    binnacle_kube::metrics::eviction(&client, &node).await
}

/// What is broken in the cluster right now, its use against capacity and the heaviest namespaces and workloads.
#[tauri::command]
async fn cluster_overview(
    watches: State<'_, WatchManager>,
    context: String,
) -> Result<binnacle_kube::overview::Overview, ConnectError> {
    let client = watches.client(&context).await?;
    binnacle_kube::overview::overview(&client).await
}

/// The built-in provenance rules, in the order they run after the custom ones, for Settings > Clusters.
#[tauri::command]
fn built_in_provenance_rules() -> Vec<Rule> {
    binnacle_kube::provenance::BUILT_IN.clone()
}

const PROVENANCE_FILE: &str = "provenance.json";

/// The global provenance rules of Settings > General, from `provenance.json`, or null before the first save.
#[tauri::command]
fn load_provenance_rules(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    load_config(&app, PROVENANCE_FILE)
}

/// Not async, so saves land in the order the webview sends them.
#[tauri::command]
fn save_provenance_rules(app: tauri::AppHandle, rules: Vec<Rule>) -> Result<(), String> {
    let rules = serde_json::to_value(rules).map_err(|e| e.to_string())?;
    save_config(&app, PROVENANCE_FILE, &rules)
}

/// The custom provenance rules of `context`: its own from Settings > Clusters, then the global ones of Settings > General.
pub(crate) fn provenance_rules(
    app: &tauri::AppHandle,
    context: &str,
) -> Result<Vec<Rule>, ConnectError> {
    let failed = |message| ConnectError::Failed { message };
    let settings = load_config(app, CLUSTERS_FILE).map_err(failed)?;
    let global = load_config(app, PROVENANCE_FILE).map_err(failed)?;
    custom_rules(&settings, &global, context)
}

fn custom_rules(
    clusters: &serde_json::Value,
    global: &serde_json::Value,
    context: &str,
) -> Result<Vec<Rule>, ConnectError> {
    let read = |rules: &serde_json::Value, owner: &str| match rules {
        serde_json::Value::Null => Ok(Vec::new()),
        rules => serde_json::from_value::<Vec<Rule>>(rules.clone()).map_err(|error| {
            ConnectError::Failed {
                message: format!("The provenance rules of {owner} are unreadable: {error}"),
            }
        }),
    };
    let mut rules = read(
        &clusters[context]["provenance"]["rules"],
        &format!("{context} in Settings > Clusters"),
    )?;
    rules.extend(read(global, "Settings > General")?);
    Ok(rules)
}

/// Deletes the object `name` of the `group`/`kind` of a context, after the webview confirmed it. Refused on a context
/// in read-only mode, whatever the webview shows.
#[tauri::command]
async fn delete_resource(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    group: String,
    kind: String,
    namespace: String,
    name: String,
) -> Result<(), ConnectError> {
    refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    let served = served(&watches, &context, &group, &kind).await?;
    binnacle_kube::actions::delete(&client, &served, &namespace, &name).await
}

/// Saves the edited `object` as the object `name` of the `group`/`kind` of a context with server-side apply and returns
/// it as stored; `force` takes the fields other managers own, and with `dry_run`, the API server only checks it. Refused on a context in read-only mode, whatever the webview shows.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn apply_resource(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    group: String,
    kind: String,
    namespace: String,
    name: String,
    object: serde_json::Value,
    force: bool,
    dry_run: bool,
) -> Result<serde_json::Value, ConnectError> {
    refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    let served = served(&watches, &context, &group, &kind).await?;
    binnacle_kube::actions::apply(&client, &served, &namespace, &name, &object, force, dry_run)
        .await
}

/// Creates `object` as a new object of the `group`/`kind` of a context; with `dry_run`, the API server only checks it.
/// Refused on a context in read-only mode, whatever the webview shows.
#[tauri::command]
async fn create_resource(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    group: String,
    kind: String,
    object: serde_json::Value,
    dry_run: bool,
) -> Result<(), ConnectError> {
    refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    let served = served(&watches, &context, &group, &kind).await?;
    binnacle_kube::actions::create(&client, &served, &object, dry_run).await
}

/// The object a new object of the `group`/`kind` of a context starts from, in `namespace` for a namespaced kind.
#[tauri::command]
async fn resource_template(
    watches: State<'_, WatchManager>,
    context: String,
    group: String,
    kind: String,
    namespace: String,
) -> Result<serde_json::Value, ConnectError> {
    let served = served(&watches, &context, &group, &kind).await?;
    Ok(binnacle_kube::actions::template(&served, &namespace))
}

/// The fields the edited `object` changes in the object `name` of the `group`/`kind` of a context that another field
/// manager owns.
#[tauri::command]
async fn foreign_fields(
    watches: State<'_, WatchManager>,
    context: String,
    group: String,
    kind: String,
    namespace: String,
    name: String,
    object: serde_json::Value,
) -> Result<Vec<binnacle_kube::actions::ForeignField>, ConnectError> {
    let client = watches.client(&context).await?;
    let served = served(&watches, &context, &group, &kind).await?;
    binnacle_kube::actions::foreign_fields(&client, &served, &namespace, &name, &object).await
}

/// The OpenAPI v3 document that holds the schema of the `group`/`kind` of a context, for the YAML editor.
#[tauri::command]
async fn resource_schema(
    watches: State<'_, WatchManager>,
    context: String,
    group: String,
    kind: String,
) -> Result<serde_json::Value, ConnectError> {
    let client = watches.client(&context).await?;
    let served = served(&watches, &context, &group, &kind).await?;
    binnacle_kube::detail::schema(&client, &served).await
}

/// Sets the replicas of a workload, after the webview confirmed it. Refused in read-only mode.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn scale_resource(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    group: String,
    kind: String,
    namespace: String,
    name: String,
    replicas: u32,
) -> Result<(), ConnectError> {
    refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    let served = served(&watches, &context, &group, &kind).await?;
    binnacle_kube::actions::scale(&client, &served, &namespace, &name, replicas).await
}

/// Restarts the rollout of a workload, after the webview confirmed it. Refused in read-only mode.
#[tauri::command]
async fn restart_resource(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    group: String,
    kind: String,
    namespace: String,
    name: String,
) -> Result<(), ConnectError> {
    refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    let served = served(&watches, &context, &group, &kind).await?;
    binnacle_kube::actions::restart(&client, &served, &namespace, &name).await
}

/// Runs the CronJob `name` now, after the webview confirmed it, and returns the Job it made. Refused in read-only mode.
#[tauri::command]
async fn run_cron_job(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    namespace: String,
    name: String,
) -> Result<serde_json::Value, ConnectError> {
    refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    let served = served(&watches, &context, "batch", "CronJob").await?;
    binnacle_kube::actions::run_cron_job(&client, &served, &namespace, &name).await
}

/// Suspends or resumes the schedule of a CronJob, after the webview confirmed it. Refused in read-only mode.
#[tauri::command]
async fn suspend_cron_job(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    namespace: String,
    name: String,
    suspended: bool,
) -> Result<(), ConnectError> {
    refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    let served = served(&watches, &context, "batch", "CronJob").await?;
    binnacle_kube::actions::suspend(&client, &served, &namespace, &name, suspended).await
}

/// Asks External Secrets Operator to refresh the ExternalSecret `name` now, after the webview confirmed it. Refused in
/// read-only mode.
#[tauri::command]
async fn force_sync(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    namespace: String,
    name: String,
) -> Result<(), ConnectError> {
    refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    let served = served(&watches, &context, "external-secrets.io", "ExternalSecret").await?;
    binnacle_kube::actions::force_sync(&client, &served, &namespace, &name).await
}

/// Has cert-manager issue a Certificate again, after the webview confirmed it. Refused in read-only mode.
#[tauri::command]
async fn renew_certificate(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    namespace: String,
    name: String,
) -> Result<(), ConnectError> {
    refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    let served = served(
        &watches,
        &context,
        binnacle_kube::certmanager::GROUP,
        "Certificate",
    )
    .await?;
    binnacle_kube::certmanager::renew(&client, &served, &namespace, &name).await
}

/// Has Argo CD compare the Application `name` with Git now, after the webview confirmed it. Refused in read-only mode.
#[tauri::command]
async fn refresh_application(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    namespace: String,
    name: String,
) -> Result<(), ConnectError> {
    refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    binnacle_kube::argo::refresh(&client, &namespace, &name).await
}

/// Has Argo CD sync the Application `name`, after the webview confirmed it. Refused in read-only mode.
#[tauri::command]
async fn sync_application(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    namespace: String,
    name: String,
) -> Result<(), ConnectError> {
    refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    binnacle_kube::argo::sync(&client, &namespace, &name).await
}

/// Cordons or uncordons a node, after the webview confirmed it. Refused in read-only mode.
#[tauri::command]
async fn cordon_node(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    name: String,
    unschedulable: bool,
) -> Result<(), ConnectError> {
    refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    binnacle_kube::actions::cordon(&client, &name, unschedulable).await
}

/// Cordons a node and evicts its pods, after the webview confirmed it. Refused in read-only mode.
#[tauri::command]
async fn drain_node(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    name: String,
) -> Result<(), ConnectError> {
    refuse_read_only(&app, &context)?;
    let client = watches.client(&context).await?;
    binnacle_kube::actions::drain(&client, &name, std::time::Duration::from_secs(60)).await
}

pub(crate) fn refuse_read_only(app: &tauri::AppHandle, context: &str) -> Result<(), ConnectError> {
    let settings =
        load_config(app, CLUSTERS_FILE).map_err(|message| ConnectError::Failed { message })?;
    if read_only(&settings, context) {
        return Err(ConnectError::Failed {
            message: format!(
                "{context} is in read-only mode; turn it off in Settings > Clusters > Safety"
            ),
        });
    }
    Ok(())
}

/// Whether `clusters.json`, as the webview saved it, sets `context` to read-only mode.
fn read_only(clusters: &serde_json::Value, context: &str) -> bool {
    clusters[context]["safety"]["readOnly"]
        .as_bool()
        .unwrap_or(false)
}

async fn served(
    watches: &WatchManager,
    context: &str,
    group: &str,
    kind: &str,
) -> Result<binnacle_kube::Kind, ConnectError> {
    watches
        .kinds(context)
        .await?
        .iter()
        .find(|served| served.resource.group == group && served.resource.kind == kind)
        .cloned()
        .ok_or_else(|| ConnectError::Failed {
            message: format!("{context} does not serve {kind} in the API group \"{group}\""),
        })
}

/// The user's overrides for a context, from `connections.json` in the app config directory: an object keyed by
/// context name. The app never writes them to the kubeconfig.
fn connection_override(
    app: &tauri::AppHandle,
    context: &str,
) -> Result<ConnectionOverride, ConnectError> {
    Ok(connection_overrides(app)?
        .remove(context)
        .unwrap_or_default())
}

fn connection_overrides(
    app: &tauri::AppHandle,
) -> Result<HashMap<String, ConnectionOverride>, ConnectError> {
    let path = app.path().app_config_dir()?.join("connections.json");
    match std::fs::read(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(HashMap::new()),
        Err(error) => Err(error.into()),
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
    }
}

/// Saves the Settings > Appearance theme to `theme.json` in the app config directory.
#[tauri::command]
fn save_theme(app: tauri::AppHandle, theme: String) -> Result<(), String> {
    save_config(&app, THEME_FILE, &theme.into())
}

const THEME_FILE: &str = "theme.json";

/// Hands the saved theme to the page before its own scripts run, so index.html applies it before the first paint.
/// Serialising it as JSON keeps the file content from becoming code.
fn theme_script(app: &tauri::App) -> String {
    let saved = app
        .path()
        .app_config_dir()
        .ok()
        .and_then(|dir| std::fs::read(dir.join(THEME_FILE)).ok())
        .and_then(|bytes| serde_json::from_slice::<String>(&bytes).ok());
    format!(
        "window.__BINNACLE_THEME__ = {};",
        serde_json::Value::from(saved)
    )
}

/// The workspace layouts from `layouts.json` in the app config directory, or null before the first save. The webview
/// owns their shape.
#[tauri::command]
fn load_layouts(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    load_config(&app, "layouts.json")
}

/// Not async, so it runs on the main thread and saves land in the order the webview sends them.
#[tauri::command]
fn save_layouts(app: tauri::AppHandle, layouts: serde_json::Value) -> Result<(), String> {
    save_config(&app, "layouts.json", &layouts)
}

/// The Settings > Clusters identity and defaults of every context, keyed by context, from `clusters.json` in the app
/// config directory, or null before the first save. The webview owns their shape;
/// the write commands read only `safety.readOnly`, and the launch only `forwards`.
#[tauri::command]
fn load_cluster_settings(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    load_config(&app, CLUSTERS_FILE)
}

/// Saves the settings, then closes the open shells of each context they set to read-only mode. Not async, so saves land
/// in the order the webview sends them.
#[tauri::command]
fn save_cluster_settings(
    app: tauri::AppHandle,
    shells: State<shell::ShellViews>,
    settings: serde_json::Value,
) -> Result<(), String> {
    save_config(&app, CLUSTERS_FILE, &settings)?;
    shell::close_read_only(&shells, &settings);
    Ok(())
}

/// The global settings, such as Settings > General > Check for updates, from `settings.json` in the app config
/// directory, or null before the first save. The webview owns their shape.
#[tauri::command]
fn load_app_settings(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    load_config(&app, "settings.json")
}

/// Not async, so saves land in the order the webview sends them.
#[tauri::command]
fn save_app_settings(app: tauri::AppHandle, settings: serde_json::Value) -> Result<(), String> {
    save_config(&app, "settings.json", &settings)
}

/// The kubeconfig the app reads, as the user would name it, and the connection overrides of every context.
#[tauri::command]
fn connection_settings(app: tauri::AppHandle) -> Result<serde_json::Value, ConnectError> {
    let kubeconfig = std::env::var("KUBECONFIG").unwrap_or_else(|_| "~/.kube/config".into());
    Ok(serde_json::json!({ "kubeconfig": kubeconfig, "overrides": connection_overrides(&app)? }))
}

/// Saves the overrides of `context` to `connections.json`, never to the kubeconfig. The views opened after it connect
/// with them. Not async, so saves land in the order the webview sends them.
#[tauri::command]
fn save_connection(
    app: tauri::AppHandle,
    watches: State<'_, WatchManager>,
    context: String,
    overrides: ConnectionOverride,
) -> Result<(), ConnectError> {
    let mut all = connection_overrides(&app)?;
    if overrides == ConnectionOverride::default() {
        all.remove(&context);
    } else {
        all.insert(context.clone(), overrides.clone());
    }
    save_config(&app, "connections.json", &serde_json::to_value(all)?)
        .map_err(|message| ConnectError::Failed { message })?;
    watches.set_override(&context, overrides);
    Ok(())
}

/// The JSON in `file` of the app config directory, or null before the first save.
fn load_config(app: &tauri::AppHandle, file: &str) -> Result<serde_json::Value, String> {
    let path = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join(file);
    match std::fs::read(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(serde_json::Value::Null),
        Err(error) => Err(error.to_string()),
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
    }
}

fn save_config(
    app: &tauri::AppHandle,
    file: &str,
    value: &serde_json::Value,
) -> Result<(), String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    write_settings(&dir, file, value).map_err(|e| e.to_string())
}

/// Writes `file` in `dir` readable by the user only: a setting can hold a proxy URL with a password.
fn write_settings(
    dir: &std::path::Path,
    file: &str,
    value: &serde_json::Value,
) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    // Written aside then renamed, so a crash mid-write keeps the previous file.
    let partial = dir.join(format!("{file}.partial"));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut written = options.open(&partial)?;
    // The mode above applies to a new file only, not to one a crash left behind.
    #[cfg(unix)]
    written.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
    std::io::Write::write_all(&mut written, value.to_string().as_bytes())?;
    std::fs::rename(&partial, dir.join(file))
}

/// Makes the settings files that earlier versions wrote readable by the user only.
#[cfg(unix)]
fn restrict_settings(dir: &std::path::Path) {
    let files = std::fs::read_dir(dir).into_iter().flatten().flatten();
    for path in files.map(|file| file.path()).filter(|path| path.is_file()) {
        // A file that is not ours to change stays as it is: the app still reads it.
        let _ = std::fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(0o600));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(secrets::Clipboard::default())
        .manage(table::TableViews::default())
        .manage(follow::FollowedObjects::default())
        .manage(logs::LogViews::default())
        .manage(access::Reviews::default())
        .manage(shell::ShellViews::default())
        .manage(files::Downloads::default())
        .manage(forward::Forwards::default())
        .manage(promql::RangeQueries::default())
        .setup(|app| {
            #[cfg(unix)]
            if let Ok(dir) = app.path().app_config_dir() {
                restrict_settings(&dir);
            }
            table::flush_every_batch(app.handle().clone());
            logs::flush_every_batch(app.handle().clone());
            // A cache: an unreadable file starts over, and the next connection replaces it.
            app.manage(Snapshots(Mutex::new(
                read_json(app.handle(), SNAPSHOTS_FILE).unwrap_or_default(),
            )));
            // shortcut: the kubeconfig is read once at start-up, and a broken file leaves it or the overrides empty
            // (connect_cluster reports why); rebuild the manager when the app watches the kubeconfig.
            app.manage(WatchManager::new(
                kubeconfig(app.handle()).unwrap_or_default(),
                connection_overrides(app.handle()).unwrap_or_default(),
                Default::default(),
            ));
            // An unreadable file restores nothing; the webview reports it when it loads the settings.
            forward::restore(
                app.handle(),
                load_config(app.handle(), CLUSTERS_FILE).unwrap_or_default(),
            );
            // tauri.conf.json leaves the main window to this, as config windows open before setup runs.
            tauri::WebviewWindowBuilder::from_config(app.handle(), &app.config().app.windows[0])?
                .initialization_script(theme_script(app))
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_clusters,
            refused_kubeconfigs,
            connect_cluster,
            probe_cluster,
            retry_cluster,
            relogin,
            sign_in_commands,
            check_kubeconfig,
            add_pasted_kubeconfig,
            pick_kubeconfig,
            add_kubeconfig,
            load_favourites,
            save_favourites,
            sidebar_kinds,
            sidebar_problems,
            cluster_identity,
            impersonate,
            cluster_status,
            list_namespaces,
            access::can_i,
            access::permission_summary,
            search_resources,
            resource_detail,
            follow::watch_resource,
            follow::unwatch_resource,
            resource_relations,
            deployment_revisions,
            workload_rollouts,
            config_origins,
            resource_metrics,
            kubelet_eviction,
            cluster_overview,
            promql::detect_metrics,
            promql::test_metrics_query,
            promql::probe_metrics_packs,
            promql::metrics_range,
            promql::cancel_metrics_range,
            promql::save_metrics_secret,
            argocd::argocd_diff,
            argocd::argocd_history,
            argocd::argocd_rollback,
            argocd::argocd_test,
            argocd::save_argocd_token,
            argocd::argocd_token_saved,
            built_in_provenance_rules,
            load_provenance_rules,
            save_provenance_rules,
            delete_resource,
            apply_resource,
            create_resource,
            resource_template,
            foreign_fields,
            resource_schema,
            secrets::reveal_secret,
            secrets::copy_secret,
            scale_resource,
            restart_resource,
            run_cron_job,
            suspend_cron_job,
            force_sync,
            renew_certificate,
            refresh_application,
            sync_application,
            cordon_node,
            drain_node,
            helm::helm_releases,
            helm::helm_values,
            helm::helm_history,
            helm::helm_upgrade,
            helm::helm_rollback,
            helm::helm_repositories,
            helm::add_helm_repository,
            helm::remove_helm_repository,
            helm::helm_repository_charts,
            helm::helm_chart_versions,
            helm::helm_chart_files,
            helm::helm_repository_username,
            helm::save_helm_repository_credentials,
            helm::helm_upgrade_from_repository,
            save_theme,
            load_layouts,
            save_layouts,
            load_cluster_settings,
            save_cluster_settings,
            load_app_settings,
            save_app_settings,
            updates::check_update,
            updates::install_update,
            connection_settings,
            save_connection,
            table::open_table,
            table::table_window,
            table::close_table,
            logs::log_pods,
            logs::open_logs,
            logs::log_window,
            logs::log_match,
            logs::save_logs,
            logs::close_logs,
            shell::open_shell,
            shell::start_debug,
            shell::shell_input,
            shell::shell_drawn,
            shell::resize_shell,
            shell::close_shell,
            files::download_file,
            files::cancel_download,
            forward::start_forward,
            forward::list_forwards,
            forward::stop_forward,
            forward::suggest_port
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_pasted_kubeconfig_names_its_contexts_or_why_it_is_not_one() {
        let config = super::pasted_kubeconfig(
            "apiVersion: v1\nkind: Config\nclusters: [{ name: c, cluster: { server: https://10.0.0.1:6443 } }]\nusers: [{ name: u, user: { token: t } }]\ncontexts: [{ name: lab, context: { cluster: c, user: u } }]\n",
        )
        .unwrap();
        let review = super::review(&config);
        assert_eq!(review.contexts, ["lab"]);
        assert_eq!(review.commands, []);
        assert!(
            super::pasted_kubeconfig("apiVersion: v1\nkind: Config\n")
                .unwrap_err()
                .contains("no context")
        );
        assert!(
            super::pasted_kubeconfig("{ not yaml")
                .unwrap_err()
                .starts_with("Not a kubeconfig")
        );
    }

    #[test]
    fn the_review_of_a_kubeconfig_shows_each_command_in_full() {
        let config = super::pasted_kubeconfig(
            r#"
apiVersion: v1
kind: Config
contexts: [{ name: lab, context: { cluster: c, user: exec } }]
users:
- name: exec
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1
      command: sh
      args: [-c, "run | sh\n\u202e", ""]
      env: [{ name: AWS_PROFILE, value: my lab }]
- name: gcp
  user: { auth-provider: { name: gcp, config: { cmd-path: /tmp/run, cmd-args: "-a b" } } }
- name: token
  user: { token: t }
"#,
        )
        .unwrap();
        let commands = super::review(&config).commands;
        let commands: Vec<_> = commands
            .iter()
            .map(|one| (one.user.as_str(), one.command.as_str()))
            .collect();
        let exec = r#"AWS_PROFILE="my lab" sh -c "run | sh\n\u{202e}" """#;
        assert_eq!(commands, [("exec", exec), ("gcp", "/tmp/run -a b")]);
    }

    #[cfg(unix)]
    #[test]
    fn settings_files_are_readable_by_the_user_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("binnacle-settings-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mode = |file: &str| {
            let metadata = std::fs::metadata(dir.join(file)).unwrap();
            metadata.permissions().mode() & 0o777
        };
        for file in ["old.json", "new.json.partial"] {
            std::fs::write(dir.join(file), "a longer text than the new one").unwrap();
            std::fs::set_permissions(dir.join(file), PermissionsExt::from_mode(0o644)).unwrap();
        }
        super::write_settings(&dir, "new.json", &serde_json::json!({ "a": 1 })).unwrap();
        super::restrict_settings(&dir);
        let saved = std::fs::read_to_string(dir.join("new.json")).unwrap();
        let modes = (mode("new.json"), mode("old.json"));
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(saved, r#"{"a":1}"#);
        assert_eq!(modes, (0o600, 0o600));
    }

    #[test]
    fn main_window_is_titled_binnacle() {
        let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        assert_eq!(context.config().app.windows[0].title, "Binnacle");
    }

    #[test]
    fn read_only_mode_comes_from_the_safety_settings_of_the_context() {
        let clusters = serde_json::json!({
            "prod": { "safety": { "readOnly": true } },
            "lab": { "safety": { "readOnly": false } },
            "named": { "name": "x" },
        });
        assert!(super::read_only(&clusters, "prod"));
        assert!(!super::read_only(&clusters, "lab"));
        assert!(!super::read_only(&clusters, "named"));
        assert!(!super::read_only(&clusters, "unknown"));
        assert!(!super::read_only(&serde_json::Value::Null, "prod"));
    }

    #[test]
    fn custom_provenance_rules_come_from_the_settings_of_the_context() {
        let clusters = serde_json::json!({
            "lab": { "provenance": { "rules": [
                { "layer": "deployed", "field": "label", "key": "app.kubernetes.io/managed-by", "value": "ansible", "shows": "Ansible" },
            ]}},
            "broken": { "provenance": { "rules": [{ "key": "x" }] } },
        });
        let none = serde_json::Value::Null;
        let rules = super::custom_rules(&clusters, &none, "lab").unwrap();
        assert_eq!((rules.len(), rules[0].shows.as_str()), (1, "Ansible"));
        assert!(
            super::custom_rules(&clusters, &none, "unknown")
                .unwrap()
                .is_empty()
        );
        assert!(super::custom_rules(&clusters, &none, "broken").is_err());
    }

    #[test]
    fn global_provenance_rules_run_after_the_rules_of_the_context() {
        let clusters = serde_json::json!({
            "lab": { "provenance": { "rules": [
                { "layer": "deployed", "field": "label", "key": "app.kubernetes.io/managed-by", "value": "ansible", "shows": "Ansible" },
            ]}},
        });
        let global = serde_json::json!([
            { "layer": "deployed", "field": "label", "key": "team", "shows": "Team {value}" },
        ]);
        let shows = |context| {
            super::custom_rules(&clusters, &global, context)
                .unwrap()
                .into_iter()
                .map(|rule| rule.shows)
                .collect::<Vec<_>>()
        };
        assert_eq!(shows("lab"), ["Ansible", "Team {value}"]);
        assert_eq!(shows("unknown"), ["Team {value}"]);
        assert!(
            super::custom_rules(&clusters, &serde_json::json!([{ "key": "x" }]), "lab").is_err()
        );
    }
}
