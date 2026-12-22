//! One definition of unhealthy, read from the cells of a Table row, for the lists, the sidebar badges and Home.
//! Unhealthy means the object's own status says it is broken; normal transitions do not count.
use jiff::{SignedDuration, Timestamp};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::argo::SYNC;
use crate::certmanager::{EXPIRES, RENEWS};
use crate::store::{Column, duration_secs, nullable};

/// How long an object may stay Pending, or not Ready, before it counts as unhealthy.
const PENDING_TIMEOUT_SECS: f64 = 300.0;

/// The status icons of the frontend, src/theme/status.tsx, from the least to the most severe.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Status {
    #[default]
    #[serde(rename = "ok")]
    Ok,
    /// A capacity notice, such as an HPA at its maximum: shown, never counted.
    #[serde(rename = "limit")]
    Limit,
    #[serde(rename = "unk")]
    Unknown,
    #[serde(rename = "pend")]
    Pending,
    #[serde(rename = "term")]
    Terminating,
    #[serde(rename = "fail")]
    Failing,
}

impl Status {
    /// The name of the status chips of the lists, which a `status:` filter term also matches.
    pub fn name(self) -> &'static str {
        match self {
            Status::Ok => "Healthy",
            Status::Limit => "At limit",
            Status::Unknown => "Unknown",
            Status::Pending => "Pending",
            Status::Terminating => "Terminating",
            Status::Failing => "Failing",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Health {
    pub status: Status,
    /// Counted as unhealthy: Failing, Unknown, or Pending past the timeout.
    pub problem: bool,
    /// What to show rather than the Status cell: for a workload, which has none, and for a pod that runs but is not
    /// ready, which the server calls Running.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<&'static str>,
    /// When a Pending object that is not a problem yet has to be evaluated again, as no event may come by then.
    #[serde(skip)]
    pub due: Option<Timestamp>,
    /// A pod that ran to completion, or a Helm release Secret, which a list may hide.
    #[serde(skip)]
    pub completed: bool,
    /// An Argo CD Application out of sync with Git: not unhealthy, but listed right after the problems.
    #[serde(skip)]
    pub out_of_sync: bool,
}

/// A write to an object, as its `metadata.managedFields` dates it.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct Write {
    time: Option<Timestamp>,
    #[serde(deserialize_with = "nullable")]
    subresource: String,
}

/// When an object was created and last changed, which tells a rollout from a workload that stays down. A row has them
/// only when it comes with its metadata.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Dates {
    created: Option<Timestamp>,
    /// The last change of anything but the status, such as the restart or the scaling that starts a rollout.
    changed: Option<Timestamp>,
    /// The last change of the status, such as a count of ready pods.
    reported: Option<Timestamp>,
}

impl Dates {
    pub(crate) fn new(created: &str, writes: &[Write]) -> Self {
        let last = |status: bool| {
            writes
                .iter()
                .filter(|write| (write.subresource == "status") == status)
                .filter_map(|write| write.time)
                .max()
        };
        Self {
            created: created.parse().ok(),
            changed: last(false),
            reported: last(true),
        }
    }

    /// From the `metadata` of an object.
    pub(crate) fn of(metadata: &Value) -> Self {
        let writes: Vec<Write> =
            Deserialize::deserialize(&metadata["managedFields"]).unwrap_or_default();
        Self::new(
            metadata["creationTimestamp"].as_str().unwrap_or_default(),
            &writes,
        )
    }
}

/// Whether `evaluate` reads the changes of a `kind` object.
pub(crate) fn reads_changes(kind: &str) -> bool {
    matches!(kind, "Pod" | "Deployment" | "StatefulSet" | "DaemonSet")
}

/// Keeps of the managedFields of `metadata` only what `Dates` reads, as the fields they list are most of its bytes.
pub(crate) fn keep_changes(metadata: &mut Value) {
    for write in metadata["managedFields"]
        .as_array_mut()
        .into_iter()
        .flatten()
    {
        *write = json!({ "time": write["time"], "subresource": write["subresource"] });
    }
}

/// Whether the health of a row depends on when its object changed, which only its metadata tells.
pub(crate) fn needs_dates(kind: &str, columns: &[Column], cells: &[Value]) -> bool {
    reads_changes(kind)
        && evaluate(kind, columns, cells, &Dates::default())
            .label
            .is_some_and(|label| label != AVAILABLE && label != SCALED_TO_ZERO)
}

const AVAILABLE: &str = "Available";
const SCALED_TO_ZERO: &str = "Scaled to 0";
const NOT_READY: &str = "Not ready";

/// The health of a Deployment, StatefulSet or DaemonSet that has `ready` of the `desired` pods, `updated` of them to its
/// last template when its row tells. A rollout is a normal transition while it is recent or still replaces pods; past
/// that, a workload with no ready pod fails, and one with some is Pending and counted.
fn workload(ready: i64, desired: i64, updated: Option<i64>, dates: &Dates) -> Health {
    let of = |status, problem, label| Health {
        status,
        problem,
        label: Some(label),
        ..Health::default()
    };
    if desired == 0 {
        return of(Status::Ok, false, SCALED_TO_ZERO);
    }
    if ready >= desired {
        return of(Status::Ok, false, AVAILABLE);
    }
    // The row of a StatefulSet does not tell the updated ones.
    let replacing = updated.map_or(ready > 0, |updated| updated < desired);
    // A crash loop changes the ready count too, so the status dates a rollout only while it replaces pods.
    let moved = dates
        .changed
        .or(dates.created)
        .max(dates.reported.filter(|_| replacing));
    let due = pending_until(moved);
    if due.is_some() {
        Health {
            due,
            ..of(Status::Pending, false, "Rolling out")
        }
    } else if ready == 0 {
        of(Status::Failing, true, "Failing")
    } else {
        of(Status::Pending, true, NOT_READY)
    }
}

/// When a transition that began at `since` times out; None when it already did, or for no time.
fn pending_until(since: Option<Timestamp>) -> Option<Timestamp> {
    since
        .and_then(|since| {
            since
                .checked_add(SignedDuration::from_secs_f64(PENDING_TIMEOUT_SECS))
                .ok()
        })
        .filter(|until| *until > Timestamp::now())
}

/// The health of a `kind` object from its row: the ready count of a workload, else the Status (or Argo CD Health Status)
/// cell, else a Ready condition cell, else an HPA at its maximum. The age, or for a pod that runs but is not ready its
/// last change, times Pending out. A Certificate that expired or is late to renew fails, whatever its Ready cell says.
pub fn evaluate(kind: &str, columns: &[Column], cells: &[Value], dates: &Dates) -> Health {
    let cell = |name: &str| {
        columns
            .iter()
            .position(|column| column.name == name && column.priority == 0)
            .and_then(|index| cells.get(index))
    };
    let text = |name: &str| cell(name).and_then(Value::as_str);
    let number = |name: &str| cell(name).and_then(Value::as_i64);
    let counts = match kind {
        "Deployment" | "StatefulSet" => text("Ready").and_then(|ready| {
            let (ready, desired) = ready.split_once('/')?;
            Some((ready.parse().ok()?, desired.parse().ok()?))
        }),
        "DaemonSet" => number("Ready").zip(number("Desired")),
        _ => None,
    };
    if let Some((ready, desired)) = counts {
        return workload(ready, desired, number("Up-to-date"), dates);
    }
    let status_cell = text("Status");
    // Containers that ran to completion beside others make the server say NotReady.
    let not_ready = kind == "Pod"
        && matches!(status_cell, Some("Running" | "NotReady"))
        && text("Ready")
            .and_then(|ready| ready.split_once('/'))
            .is_some_and(|(ready, all)| ready != all);
    let status = status_cell
        .or_else(|| text("Health Status"))
        .map(|status| of_status(kind, status))
        .or_else(|| text("Ready").and_then(of_condition))
        .or_else(|| {
            let (replicas, max) = (number("Replicas")?, number("MaxPods")?);
            (max > 0 && replicas >= max).then_some(Status::Limit)
        })
        .unwrap_or_default();
    let status = if not_ready {
        Status::Pending
    } else if kind == "Certificate" && lapsing(text(EXPIRES), text(RENEWS)) {
        Status::Failing
    } else {
        status
    };
    let since = dates.reported.filter(|_| not_ready).or(dates.created);
    let due = pending_until(since).filter(|_| status == Status::Pending);
    let stuck = || match since {
        Some(_) => due.is_none(),
        // The server rendered it when it sent the row.
        None => text("Age")
            .and_then(duration_secs)
            .is_some_and(|age| age > PENDING_TIMEOUT_SECS),
    };
    Health {
        status,
        problem: match status {
            Status::Failing | Status::Unknown => true,
            Status::Pending => stuck(),
            Status::Ok | Status::Limit | Status::Terminating => false,
        },
        label: not_ready.then_some(NOT_READY),
        due,
        completed: (kind == "Pod" && matches!(status_cell, Some("Completed" | "Succeeded")))
            || (kind == "Secret" && text("Type") == Some("helm.sh/release.v1")),
        out_of_sync: kind == "Application" && text(SYNC) == Some("OutOfSync"),
    }
}

fn of_status(kind: &str, status: &str) -> Status {
    // A node shows `Ready,SchedulingDisabled`.
    let status = status.split(',').next().unwrap_or_default();
    let progress = |text: &str| {
        text.split_once('/').is_some_and(|(done, all)| {
            [done, all]
                .iter()
                .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
        })
    };
    match status {
        "Terminating" => Status::Terminating,
        "Unknown" | "ContainerStatusUnknown" => Status::Unknown,
        "Pending" | "ContainerCreating" | "PodInitializing" | "SchedulingGated" => Status::Pending,
        _ if status.strip_prefix("Init:").is_some_and(progress) => Status::Pending,
        "Failed" | "Error" | "CrashLoopBackOff" | "Degraded" | "Missing" | "NotReady" | "Lost"
        | "Evicted" | "FailureTarget" => Status::Failing,
        // The Ready reasons External Secrets Operator prints when an ExternalSecret or a store fails
        // (apis/externalsecrets/v1 externalsecret_types.go and secretstore_types.go).
        "SecretSyncedError"
        | "ResourceSyncedError"
        | "SecretMissing"
        | "ResourceMissing"
        | "SecretImmutable"
        | "SecretOwnedByOther"
        | "InvalidStoreConfiguration"
        | "InvalidProviderConfig"
        | "ProviderNotFound"
        | "ValidationFailed" => Status::Failing,
        // Any other pod status is why a container waits or stopped, such as ImagePullBackOff or OOMKilled.
        _ if kind == "Pod" && !matches!(status, "Running" | "Completed" | "Succeeded") => {
            Status::Failing
        }
        _ => Status::Ok,
    }
}

/// A Certificate that expired, or that cert-manager has not renewed past the timeout after its renewal time, so it is
/// going to expire. A renewal on time is a normal transition. The times are the cells `certmanager::add_validity` adds.
fn lapsing(expires: Option<&str>, renews: Option<&str>) -> bool {
    let now = jiff::Timestamp::now();
    let at = |time: Option<&str>| time.and_then(|time| time.parse::<jiff::Timestamp>().ok());
    at(expires).is_some_and(|expires| expires <= now)
        || at(renews)
            .is_some_and(|renews| now.duration_since(renews).as_secs_f64() > PENDING_TIMEOUT_SECS)
}

/// A Ready condition column, as cert-manager and many other CRDs print it; a pod's `1/2` is not one.
fn of_condition(ready: &str) -> Option<Status> {
    match ready {
        "True" => Some(Status::Ok),
        "False" => Some(Status::Pending),
        "Unknown" => Some(Status::Unknown),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn columns(names: &[&str]) -> Vec<Column> {
        names
            .iter()
            .map(|name| Column {
                name: (*name).into(),
                kind: "string".into(),
                format: String::new(),
                priority: 0,
            })
            .collect()
    }

    fn health(kind: &str, names: &[&str], cells: Value) -> (Status, bool) {
        let cells = cells.as_array().unwrap();
        let Health {
            status, problem, ..
        } = evaluate(kind, &columns(names), cells, &Dates::default());
        (status, problem)
    }

    #[test]
    fn evaluates_each_kind_and_state() {
        use Status::*;
        let pod = ["Name", "Ready", "Status", "Restarts", "Age"];
        let node = ["Name", "Status", "Roles", "Age", "Version"];
        let job = ["Name", "Status", "Completions", "Duration", "Age"];
        let pvc = ["Name", "Status", "Volume", "Age"];
        let namespace = ["Name", "Status", "Age"];
        let certificate = ["Name", "Ready", "Secret", "Age"];
        let application = ["Name", "Sync Status", "Health Status"];
        let hpa = [
            "Name",
            "Reference",
            "Targets",
            "MinPods",
            "MaxPods",
            "Replicas",
            "Age",
        ];
        let deployment = ["Name", "Ready", "Up-to-date", "Available", "Age"];
        let daemon_set = [
            "Name",
            "Desired",
            "Current",
            "Ready",
            "Up-to-date",
            "Available",
            "Node Selector",
            "Age",
        ];
        let external_secret = ["Name", "Store", "Refresh Interval", "Status", "Ready"];
        let cases = [
            (
                "ExternalSecret",
                &external_secret[..],
                json!(["db", "vault", "1h", "SecretSynced", "True"]),
                (Ok, false),
            ),
            (
                "ExternalSecret",
                &external_secret[..],
                json!(["db", "vault", "1h", "SecretSyncedError", "False"]),
                (Failing, true),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "1/1", "Running", 0, "3d"]),
                (Ok, false),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "0/1", "Completed", 0, "3d"]),
                (Ok, false),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "1/2", "CrashLoopBackOff", 14, "3d"]),
                (Failing, true),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "0/1", "ImagePullBackOff", 0, "1m"]),
                (Failing, true),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "0/1", "OOMKilled", 3, "1h"]),
                (Failing, true),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "0/1", "Init:CrashLoopBackOff", 3, "1h"]),
                (Failing, true),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "0/1", "Error", 0, "1h"]),
                (Failing, true),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "0/1", "Pending", 0, "4m"]),
                (Pending, false),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "0/1", "Pending", 0, "6m"]),
                (Pending, true),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "0/1", "ContainerCreating", 0, "1h"]),
                (Pending, true),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "0/1", "Init:0/2", 0, "30s"]),
                (Pending, false),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "1/1", "Terminating", 0, "12d"]),
                (Terminating, false),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "1/1", "Unknown", 2, "21d"]),
                (Unknown, true),
            ),
            (
                "Node",
                &node[..],
                json!(["n", "Ready", "worker", "9d", "v1.33"]),
                (Ok, false),
            ),
            (
                "Node",
                &node[..],
                json!(["n", "Ready,SchedulingDisabled", "", "9d", ""]),
                (Ok, false),
            ),
            (
                "Node",
                &node[..],
                json!(["n", "NotReady", "worker", "9d", "v1.33"]),
                (Failing, true),
            ),
            (
                "Job",
                &job[..],
                json!(["j", "Complete", "1/1", "5s", "1d"]),
                (Ok, false),
            ),
            (
                "Job",
                &job[..],
                json!(["j", "Running", "0/1", "5s", "1d"]),
                (Ok, false),
            ),
            (
                "Job",
                &job[..],
                json!(["j", "Suspended", "0/1", "", "1d"]),
                (Ok, false),
            ),
            (
                "Job",
                &job[..],
                json!(["j", "Failed", "0/1", "5s", "1d"]),
                (Failing, true),
            ),
            (
                "PersistentVolumeClaim",
                &pvc[..],
                json!(["c", "Bound", "pv-1", "1d"]),
                (Ok, false),
            ),
            (
                "PersistentVolumeClaim",
                &pvc[..],
                json!(["c", "Pending", "", "1d"]),
                (Pending, true),
            ),
            (
                "PersistentVolumeClaim",
                &pvc[..],
                json!(["c", "Lost", "", "1d"]),
                (Failing, true),
            ),
            (
                "Namespace",
                &namespace[..],
                json!(["ns", "Terminating", "1d"]),
                (Terminating, false),
            ),
            (
                "Certificate",
                &certificate[..],
                json!(["c", "True", "tls", "1d"]),
                (Ok, false),
            ),
            (
                "Certificate",
                &certificate[..],
                json!(["c", "False", "tls", "2m"]),
                (Pending, false),
            ),
            (
                "Certificate",
                &certificate[..],
                json!(["c", "False", "tls", "1d"]),
                (Pending, true),
            ),
            (
                "Application",
                &application[..],
                json!(["app", "OutOfSync", "Healthy"]),
                (Ok, false),
            ),
            (
                "Application",
                &application[..],
                json!(["app", "Synced", "Progressing"]),
                (Ok, false),
            ),
            (
                "Application",
                &application[..],
                json!(["app", "Synced", "Suspended"]),
                (Ok, false),
            ),
            (
                "Application",
                &application[..],
                json!(["app", "Synced", "Degraded"]),
                (Failing, true),
            ),
            (
                "Application",
                &application[..],
                json!(["app", "OutOfSync", "Missing"]),
                (Failing, true),
            ),
            (
                "Application",
                &application[..],
                json!(["app", "Unknown", "Unknown"]),
                (Unknown, true),
            ),
            (
                "HorizontalPodAutoscaler",
                &hpa[..],
                json!(["h", "Deployment/web", "50%/80%", 1, 5, 3, "1d"]),
                (Ok, false),
            ),
            (
                "HorizontalPodAutoscaler",
                &hpa[..],
                json!(["h", "Deployment/web", "95%/80%", 1, 5, 5, "1d"]),
                (Limit, false),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "0/1", "Running", 0, "4m"]),
                (Pending, false),
            ),
            (
                "Pod",
                &pod[..],
                json!(["a", "1/2", "Running", 0, "1h"]),
                (Pending, true),
            ),
            // One container of the pod ran to completion.
            (
                "Pod",
                &pod[..],
                json!(["a", "1/2", "NotReady", 0, "1h"]),
                (Pending, true),
            ),
            (
                "Deployment",
                &deployment[..],
                json!(["d", "0/2", 2, 0, "1d"]),
                (Failing, true),
            ),
            (
                "Deployment",
                &deployment[..],
                json!(["d", "1/3", 3, 1, "1d"]),
                (Pending, true),
            ),
            (
                "Deployment",
                &deployment[..],
                json!(["d", "3/3", 3, 3, "1d"]),
                (Ok, false),
            ),
            // Scaled to zero.
            (
                "Deployment",
                &deployment[..],
                json!(["d", "0/0", 0, 0, "1d"]),
                (Ok, false),
            ),
            (
                "StatefulSet",
                &["Name", "Ready", "Age"][..],
                json!(["s", "0/1", "1d"]),
                (Failing, true),
            ),
            (
                "DaemonSet",
                &daemon_set[..],
                json!(["d", 3, 3, 0, 3, 0, "<none>", "1d"]),
                (Failing, true),
            ),
            // No node matches its selector.
            (
                "DaemonSet",
                &daemon_set[..],
                json!(["d", 0, 0, 0, 0, 0, "gpu=true", "1d"]),
                (Ok, false),
            ),
            // Free-text statuses of other kinds are not read as broken.
            (
                "Widget",
                &namespace[..],
                json!(["w", "Reconciling", "1d"]),
                (Ok, false),
            ),
        ];
        for (kind, names, cells, expected) in cases {
            assert_eq!(
                health(kind, names, cells.clone()),
                expected,
                "{kind} {cells}"
            );
        }
    }

    #[test]
    fn fails_a_certificate_that_expired_or_is_late_to_renew() {
        let columns = columns(&["Name", "Ready", "Secret", "Age", EXPIRES, RENEWS]);
        let from_now = |hours: i64| {
            let at = jiff::Timestamp::now() + jiff::SignedDuration::from_hours(hours);
            json!(at.to_string())
        };
        let health = |ready: &str, expires: Value, renews: Value| {
            let cells = json!(["c", ready, "tls", "60d", expires, renews]);
            let Health {
                status, problem, ..
            } = evaluate(
                "Certificate",
                &columns,
                cells.as_array().unwrap(),
                &Dates::default(),
            );
            (status, problem)
        };
        use Status::*;
        assert_eq!(
            health("True", from_now(24 * 60), from_now(24 * 30)),
            (Ok, false)
        );
        // Renewing on time, or within the timeout after the renewal time.
        assert_eq!(health("True", from_now(24 * 30), from_now(0)), (Ok, false));
        assert_eq!(
            health("True", from_now(24 * 29), from_now(-1)),
            (Failing, true)
        );
        assert_eq!(health("True", from_now(-1), from_now(-24)), (Failing, true));
        assert_eq!(health("False", Value::Null, Value::Null), (Pending, true));
        // Another kind with the same cells is not read as a Certificate.
        let cells = json!(["c", "True", "tls", "60d", from_now(-1), from_now(-24)]);
        assert_eq!(
            evaluate(
                "Widget",
                &columns,
                cells.as_array().unwrap(),
                &Dates::default()
            )
            .status,
            Ok
        );
    }

    #[test]
    fn reads_only_the_columns_kubectl_get_shows() {
        let mut columns = columns(&["Name", "Ready", "Status"]);
        // cert-manager prints its status message as a wide column.
        columns[2].priority = 1;
        let health = evaluate(
            "Certificate",
            &columns,
            json!(["c", "True", "Failed"]).as_array().unwrap(),
            &Dates::default(),
        );
        assert_eq!(health, Health::default());
    }

    #[test]
    fn marks_only_pods_that_ran_to_completion_as_completed() {
        let pod = columns(&["Name", "Status"]);
        let completed = |kind: &str, status: &str| {
            evaluate(
                kind,
                &pod,
                json!(["a", status]).as_array().unwrap(),
                &Dates::default(),
            )
            .completed
        };
        assert!(completed("Pod", "Completed"));
        assert!(!completed("Pod", "Error"));
        assert!(!completed("Pod", "Running"));
        assert!(!completed("Job", "Completed"));
    }

    #[test]
    fn marks_helm_release_secrets_as_completed_so_lists_hide_them() {
        let secret = columns(&["Name", "Type", "Data", "Age"]);
        let completed = |kind: &str, kind_type: &str| {
            evaluate(
                kind,
                &secret,
                json!(["a", kind_type, 1, "1d"]).as_array().unwrap(),
                &Dates::default(),
            )
            .completed
        };
        assert!(completed("Secret", "helm.sh/release.v1"));
        assert!(!completed("Secret", "Opaque"));
        assert!(!completed("ConfigMap", "helm.sh/release.v1"));
    }

    /// Dates of an object created 9 days ago that changed, and whose status changed, so many minutes ago.
    fn dates(changed: i64, reported: i64) -> Dates {
        let ago = |minutes: i64| Timestamp::now() - SignedDuration::from_mins(minutes);
        Dates::of(&json!({
            "creationTimestamp": ago(9 * 24 * 60),
            "managedFields": [
                { "manager": "helm", "time": ago(9 * 24 * 60) },
                { "manager": "kubectl", "time": ago(changed), "fieldsV1": {} },
                { "manager": "kube-controller-manager", "time": ago(reported), "subresource": "status" },
            ],
        }))
    }

    #[test]
    fn tells_a_rollout_from_a_workload_that_stays_down() {
        use Status::*;
        let deployment = columns(&["Name", "Ready", "Up-to-date", "Available", "Age"]);
        let stateful_set = columns(&["Name", "Ready", "Age"]);
        let deploy = |ready: &str, updated: i64, dates: Dates| {
            let cells = json!(["d", ready, updated, 0, "9d"]);
            let health = evaluate("Deployment", &deployment, cells.as_array().unwrap(), &dates);
            assert_eq!(health.due.is_some(), health.label == Some("Rolling out"));
            (health.status, health.problem, health.label.unwrap())
        };
        let sts = |ready: &str, dates: Dates| {
            let cells = json!(["s", ready, "9d"]);
            let health = evaluate(
                "StatefulSet",
                &stateful_set,
                cells.as_array().unwrap(),
                &dates,
            );
            (health.status, health.problem)
        };
        // Restarted a minute ago with the Recreate strategy, which stops every pod first.
        assert_eq!(
            deploy("0/2", 2, dates(1, 0)),
            (Pending, false, "Rolling out")
        );
        assert_eq!(deploy("0/2", 2, dates(20, 19)), (Failing, true, "Failing"));
        // A crash loop without a readiness probe is ready for a moment at each start.
        assert_eq!(deploy("0/2", 2, dates(20, 0)), (Failing, true, "Failing"));
        // A long rollout that still replaces pods, and one that stopped.
        assert_eq!(
            deploy("8/10", 4, dates(20, 1)),
            (Pending, false, "Rolling out")
        );
        assert_eq!(
            deploy("8/10", 4, dates(20, 15)),
            (Pending, true, "Not ready")
        );
        assert_eq!(deploy("1/2", 2, dates(20, 1)), (Pending, true, "Not ready"));
        assert_eq!(deploy("0/0", 0, dates(20, 20)), (Ok, false, "Scaled to 0"));
        assert_eq!(sts("0/1", dates(1, 0)), (Pending, false));
        assert_eq!(sts("0/1", dates(20, 0)), (Failing, true));
        assert_eq!(sts("2/3", dates(20, 1)), (Pending, false));
        assert_eq!(sts("2/3", dates(20, 15)), (Pending, true));
    }

    #[test]
    fn a_pod_that_runs_but_is_not_ready_times_out_from_its_last_change() {
        let pod = columns(&["Name", "Ready", "Status", "Age"]);
        let cells = json!(["a", "0/1", "Running", "9d"]);
        let health = |dates| evaluate("Pod", &pod, cells.as_array().unwrap(), &dates);
        let recent = health(dates(9, 1));
        assert_eq!(
            (recent.status, recent.problem, recent.label),
            (Status::Pending, false, Some("Not ready"))
        );
        assert!(recent.due.is_some());
        let stuck = health(dates(9, 8));
        assert_eq!((stuck.problem, stuck.due), (true, None));
    }

    #[test]
    fn keeps_what_the_dates_read_of_the_managed_fields() {
        let mut metadata = json!({ "creationTimestamp": "2026-12-01T10:00:00Z", "managedFields": [
            { "manager": "k3s", "time": "2026-12-02T10:00:00Z", "subresource": "status", "fieldsV1": { "f:status": {} } },
            { "manager": "helm", "time": "2026-12-01T10:00:00Z", "fieldsV1": { "f:spec": {} } },
        ] });
        let dates = Dates::of(&metadata);
        keep_changes(&mut metadata);
        assert_eq!(Dates::of(&metadata), dates);
        assert_eq!(dates.reported, "2026-12-02T10:00:00Z".parse().ok());
        assert!(!metadata.to_string().contains("fieldsV1"));
    }

    #[test]
    fn serializes_the_status_names_of_the_frontend() {
        let health = Health {
            status: Status::Failing,
            problem: true,
            ..Health::default()
        };
        assert_eq!(
            serde_json::to_value(health).unwrap(),
            json!({ "status": "fail", "problem": true })
        );
    }
}
