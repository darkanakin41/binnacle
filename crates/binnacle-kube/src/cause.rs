//! Why a pod is not healthy, from what its object says of its containers, its scheduling and its eviction.
use serde::{Deserialize, Serialize};

use crate::store::nullable;

/// What is wrong with a pod, from the most to the least telling when its containers disagree.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    Memory,
    Image,
    Config,
    Crash,
    Evicted,
    Unscheduled,
    Lost,
    NotReady,
    Starting,
    Other,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Cause {
    pub reason: Reason,
    /// Follows the name of the workload, such as `is out of memory`.
    pub what: &'static str,
    /// A sentence with the details, such as the limit it reached.
    pub why: String,
}

/// The parts of a pod's status and spec the cause reads.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct PodStatus {
    pub phase: String,
    reason: String,
    message: String,
    #[serde(deserialize_with = "nullable")]
    conditions: Vec<Condition>,
    #[serde(deserialize_with = "nullable")]
    init_container_statuses: Vec<ContainerStatus>,
    #[serde(deserialize_with = "nullable")]
    container_statuses: Vec<ContainerStatus>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct Condition {
    #[serde(rename = "type")]
    pub kind: String,
    pub status: String,
    reason: String,
    pub message: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct ContainerStatus {
    name: String,
    image: String,
    ready: bool,
    started: Option<bool>,
    restart_count: u64,
    state: State,
    last_state: State,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
struct State {
    waiting: Option<Stopped>,
    terminated: Option<Stopped>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Stopped {
    reason: String,
    message: String,
    exit_code: i64,
}

impl PodStatus {
    pub(crate) fn restarts(&self) -> u64 {
        self.container_statuses
            .iter()
            .chain(&self.init_container_statuses)
            .map(|container| container.restart_count)
            .sum()
    }

    /// Why the pod, which is not healthy, is not. `memory_limit` gives the limit a container sets.
    pub(crate) fn cause(&self, memory_limit: impl Fn(&str) -> Option<String>) -> Cause {
        let cause = |reason, what, why: &str| Cause {
            reason,
            what,
            why: sentence(why),
        };
        if self.reason == "Evicted" {
            return cause(Reason::Evicted, "was evicted", &self.message);
        }
        if self.reason == "NodeLost" || self.phase == "Unknown" {
            return cause(
                Reason::Lost,
                "stopped reporting",
                "Its node no longer tells its state",
            );
        }
        if let Some(scheduled) = self
            .conditions
            .iter()
            .find(|condition| condition.kind == "PodScheduled" && condition.status == "False")
        {
            let what = if scheduled.reason == "SchedulingGated" {
                "waits for its scheduling gates"
            } else {
                "waits for a node"
            };
            return cause(Reason::Unscheduled, what, &scheduled.message);
        }
        let inits = self
            .init_container_statuses
            .iter()
            .map(|c| ("Init container", c));
        let containers = self.container_statuses.iter().map(|c| ("Container", c));
        inits
            .chain(containers)
            .filter_map(|(label, container)| {
                if label == "Init container" && container.runs() {
                    return Some(cause(
                        Reason::Starting,
                        "waits for an init container",
                        &format!("{label} {} still runs", container.name),
                    ));
                }
                container.cause(&format!("{label} {}", container.name), &memory_limit)
            })
            .min_by_key(|cause| cause.reason)
            .unwrap_or_else(|| {
                cause(
                    Reason::Other,
                    "is not healthy",
                    &format!("{} {}", self.reason, self.message),
                )
            })
    }
}

impl ContainerStatus {
    fn runs(&self) -> bool {
        self.state.waiting.is_none() && self.state.terminated.is_none() && !self.ready
    }

    /// None for a container that is ready or ran to completion.
    fn cause(&self, label: &str, memory_limit: impl Fn(&str) -> Option<String>) -> Option<Cause> {
        let cause = |reason, what, why: String| {
            Some(Cause {
                reason,
                what,
                why: sentence(&why),
            })
        };
        let waiting = self.state.waiting.as_ref();
        let ended = self.state.terminated.as_ref();
        if self.ready || ended.is_some_and(|ended| ended.exit_code == 0) {
            return None;
        }
        if self.runs() {
            return if self.started == Some(false) {
                cause(
                    Reason::Starting,
                    "is still starting",
                    format!("{label} has not passed its startup probe"),
                )
            } else {
                cause(
                    Reason::NotReady,
                    "is running but not ready",
                    format!("{label} does not pass its readiness probe"),
                )
            };
        }
        let state = waiting.map_or("", |waiting| waiting.reason.as_str());
        let message = waiting.map_or("", |waiting| waiting.message.as_str());
        match state {
            "ErrImagePull"
            | "ImagePullBackOff"
            | "InvalidImageName"
            | "ErrImageNeverPull"
            | "ImageInspectError"
            | "RegistryUnavailable" => {
                let said = message.to_lowercase();
                let says = |words: &[&str]| words.iter().any(|word| said.contains(word));
                // A registry may also answer a missing image with a refusal, so as not to tell which images exist.
                return if says(&[
                    "unauthorized",
                    "denied",
                    "forbidden",
                    "authentication required",
                ]) {
                    cause(
                        Reason::Image,
                        "cannot pull its image",
                        format!("The registry refused access to {}: {message}", self.image),
                    )
                } else if says(&["not found", "manifest unknown"]) {
                    cause(
                        Reason::Image,
                        "cannot find its image",
                        format!("The registry has no image {}", self.image),
                    )
                } else {
                    cause(
                        Reason::Image,
                        "cannot pull its image",
                        format!("{}: {message}", self.image),
                    )
                };
            }
            "" | "CrashLoopBackOff" => {}
            "ContainerCreating" | "PodInitializing" => {
                return cause(
                    Reason::Starting,
                    "waits to start",
                    format!("{label}: {state}. {message}"),
                );
            }
            _ => {
                return cause(
                    Reason::Config,
                    "cannot start",
                    format!("{label}: {state}. {message}"),
                );
            }
        }
        let Some(run) = ended.or(self.last_state.terminated.as_ref()) else {
            return cause(
                Reason::Crash,
                "keeps crashing",
                format!("{label}: {message}"),
            );
        };
        if run.reason == "OOMKilled" {
            return cause(
                Reason::Memory,
                "is out of memory",
                match memory_limit(&self.name) {
                    Some(limit) => format!("{label} reached its {limit} memory limit (OOMKilled)"),
                    None => format!("{label} was killed for memory and sets no limit (OOMKilled)"),
                },
            );
        }
        if matches!(run.reason.as_str(), "StartError" | "ContainerCannotRun") {
            return cause(
                Reason::Config,
                "cannot start",
                format!("{label}: {}", run.message),
            );
        }
        let what = if waiting.is_some() {
            "keeps crashing"
        } else {
            "crashed"
        };
        if run.exit_code == 0 {
            return cause(
                Reason::Crash,
                "keeps stopping",
                format!(
                    "{label} ends with exit code 0 at each start, though it should keep running"
                ),
            );
        }
        let said = run.message.lines().next().unwrap_or_default();
        let said = if said.is_empty() {
            String::new()
        } else {
            format!(": {said}")
        };
        cause(
            Reason::Crash,
            what,
            format!("{label} exits with code {}{said}", run.exit_code),
        )
    }
}

/// The words with their spaces trimmed and a full stop, or nothing for none.
fn sentence(words: &str) -> String {
    let words = words.trim().trim_end_matches([':', ' ']);
    if words.is_empty() || words.ends_with('.') {
        words.into()
    } else {
        format!("{words}.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn cause(status: Value) -> (Reason, &'static str, String) {
        let status: PodStatus = serde_json::from_value(status).unwrap();
        let limit = |name: &str| (name == "worker").then(|| "256Mi".to_string());
        let Cause { reason, what, why } = status.cause(limit);
        (reason, what, why)
    }

    fn waiting(reason: &str, message: &str) -> Value {
        json!({ "containerStatuses": [{
            "name": "web", "image": "registry.lan/web:2.4", "state": { "waiting": { "reason": reason, "message": message } },
        }] })
    }

    #[test]
    fn says_why_a_container_stopped() {
        let crash = |last: Value| {
            json!({ "phase": "Running", "containerStatuses": [
                { "name": "proxy", "ready": true, "state": { "running": {} } },
                { "name": "worker", "state": { "waiting": { "reason": "CrashLoopBackOff", "message": "back-off 5m0s" } }, "lastState": { "terminated": last } },
            ] })
        };
        assert_eq!(
            cause(crash(json!({ "reason": "OOMKilled", "exitCode": 137 }))),
            (
                Reason::Memory,
                "is out of memory",
                "Container worker reached its 256Mi memory limit (OOMKilled).".into()
            )
        );
        assert_eq!(
            cause(crash(
                json!({ "reason": "Error", "exitCode": 1, "message": "panic: no DATABASE_URL\nstack" })
            )),
            (
                Reason::Crash,
                "keeps crashing",
                "Container worker exits with code 1: panic: no DATABASE_URL.".into()
            )
        );
        assert_eq!(
            cause(crash(json!({ "reason": "Completed", "exitCode": 0 }))).1,
            "keeps stopping"
        );
        let init = json!({ "phase": "Pending",
            "initContainerStatuses": [{ "name": "migrate", "state": { "terminated": { "reason": "Error", "exitCode": 2 } } }],
            "containerStatuses": [{ "name": "worker", "state": { "waiting": { "reason": "PodInitializing" } } }],
        });
        assert_eq!(
            cause(init),
            (
                Reason::Crash,
                "crashed",
                "Init container migrate exits with code 2.".into()
            )
        );
    }

    #[test]
    fn says_why_a_container_does_not_start() {
        assert_eq!(
            cause(waiting(
                "ImagePullBackOff",
                "ErrImagePull: registry.lan/web:2.4: not found"
            )),
            (
                Reason::Image,
                "cannot find its image",
                "The registry has no image registry.lan/web:2.4.".into()
            )
        );
        assert_eq!(
            cause(waiting(
                "ErrImagePull",
                "failed to authorize: 401 Unauthorized"
            ))
            .1,
            "cannot pull its image"
        );
        // An older kubelet does not repeat the error while it backs off.
        assert_eq!(
            cause(waiting("ImagePullBackOff", "Back-off pulling image")).2,
            "registry.lan/web:2.4: Back-off pulling image."
        );
        assert_eq!(
            cause(waiting(
                "CreateContainerConfigError",
                "secret \"db\" not found"
            )),
            (
                Reason::Config,
                "cannot start",
                "Container web: CreateContainerConfigError. secret \"db\" not found.".into()
            )
        );
        assert_eq!(
            cause(waiting("ContainerCreating", "")).2,
            "Container web: ContainerCreating."
        );
    }

    #[test]
    fn says_why_a_pod_waits_or_left() {
        let message = "0/3 nodes are available: 3 Insufficient memory.";
        let pending = json!({ "phase": "Pending", "conditions": [
            { "type": "PodScheduled", "status": "False", "reason": "Unschedulable", "message": message },
        ] });
        assert_eq!(
            cause(pending),
            (Reason::Unscheduled, "waits for a node", message.into())
        );
        let evicted = json!({ "phase": "Failed", "reason": "Evicted", "message": "The node was low on resource: memory." });
        assert_eq!(cause(evicted).1, "was evicted");
        let running = |started: bool| json!({ "phase": "Running", "containerStatuses": [{ "name": "web", "started": started, "state": { "running": {} } }] });
        assert_eq!(cause(running(true)).0, Reason::NotReady);
        assert_eq!(cause(running(false)).0, Reason::Starting);
        assert_eq!(cause(json!({ "phase": "Running" })).0, Reason::Other);
    }
}
