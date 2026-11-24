//! One definition of unhealthy, read from the cells of a Table row, for the lists, the sidebar badges and Home.
//! Unhealthy means the object's own status says it is broken; normal transitions do not count.
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::argo::SYNC;
use crate::certmanager::{EXPIRES, RENEWS};
use crate::store::{Column, duration_secs};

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
    /// A pod that ran to completion, or a Helm release Secret, which a list may hide.
    #[serde(skip)]
    pub completed: bool,
    /// An Argo CD Application out of sync with Git: not unhealthy, but listed right after the problems.
    #[serde(skip)]
    pub out_of_sync: bool,
}

/// The health of a `kind` object from its row: the Status (or Argo CD Health Status) cell, else a Ready condition cell,
/// else an HPA at its maximum. The Age cell, rendered when the row was sent, times Pending out. A Certificate that
/// expired or is late to renew fails, whatever its Ready cell says.
pub fn evaluate(kind: &str, columns: &[Column], cells: &[Value]) -> Health {
    let cell = |name: &str| {
        columns
            .iter()
            .position(|column| column.name == name && column.priority == 0)
            .and_then(|index| cells.get(index))
    };
    let text = |name: &str| cell(name).and_then(Value::as_str);
    let number = |name: &str| cell(name).and_then(Value::as_i64);
    let status_cell = text("Status");
    let status = status_cell
        .or_else(|| text("Health Status"))
        .map(|status| of_status(kind, status))
        .or_else(|| text("Ready").and_then(of_condition))
        .or_else(|| {
            let (replicas, max) = (number("Replicas")?, number("MaxPods")?);
            (max > 0 && replicas >= max).then_some(Status::Limit)
        })
        .unwrap_or_default();
    let status = if kind == "Certificate" && lapsing(text(EXPIRES), text(RENEWS)) {
        Status::Failing
    } else {
        status
    };
    let stuck = || {
        text("Age")
            .and_then(duration_secs)
            .is_some_and(|age| age > PENDING_TIMEOUT_SECS)
    };
    Health {
        status,
        problem: match status {
            Status::Failing | Status::Unknown => true,
            Status::Pending => stuck(),
            Status::Ok | Status::Limit | Status::Terminating => false,
        },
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
        } = evaluate(kind, &columns(names), cells);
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
            // A rollout in progress is a normal transition; the pods it waits on carry the problem.
            (
                "Deployment",
                &deployment[..],
                json!(["d", "1/3", 3, 1, "1d"]),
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
            } = evaluate("Certificate", &columns, cells.as_array().unwrap());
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
            evaluate("Widget", &columns, cells.as_array().unwrap()).status,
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
        );
        assert_eq!(health, Health::default());
    }

    #[test]
    fn marks_only_pods_that_ran_to_completion_as_completed() {
        let pod = columns(&["Name", "Status"]);
        let completed = |kind: &str, status: &str| {
            evaluate(kind, &pod, json!(["a", status]).as_array().unwrap()).completed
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
            )
            .completed
        };
        assert!(completed("Secret", "helm.sh/release.v1"));
        assert!(!completed("Secret", "Opaque"));
        assert!(!completed("ConfigMap", "helm.sh/release.v1"));
    }

    #[test]
    fn serializes_the_status_names_of_the_frontend() {
        let health = Health {
            status: Status::Failing,
            problem: true,
            completed: false,
            out_of_sync: false,
        };
        assert_eq!(
            serde_json::to_value(health).unwrap(),
            json!({ "status": "fail", "problem": true })
        );
    }
}
