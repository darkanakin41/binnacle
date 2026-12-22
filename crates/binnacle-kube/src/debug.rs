//! Debug containers: an ephemeral container beside one whose image has no shell.
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use k8s_openapi::api::core::v1::{ContainerState, Pod};
use kube::Client;
use kube::api::{Api, Patch, PatchParams};
use serde_json::{Value, json};

use crate::ConnectError;

const POLL: Duration = Duration::from_secs(1);
/// A slow registry takes this long to send an image.
const START_WAIT: Duration = Duration::from_secs(180);

/// Adds a container of `image` to `pod` that sees the processes of the container `target`, waits until it runs, and
/// returns its name, for a shell in it. Kubernetes cannot remove it: it stays until the pod goes.
pub async fn start(
    client: &Client,
    namespace: &str,
    pod: &str,
    target: &str,
    image: &str,
) -> Result<String, ConnectError> {
    let image = image.trim();
    if image.is_empty() {
        return Err(failed("Enter an image.".into()));
    }
    let name = new_name();
    let pods = Api::<Pod>::namespaced(client.clone(), namespace);
    let patch = Patch::Strategic(patch(&name, target, image));
    pods.patch_ephemeral_containers(pod, &PatchParams::default(), &patch)
        .await?;
    wait(&pods, pod, &name).await?;
    Ok(name)
}

fn failed(message: String) -> ConnectError {
    ConnectError::Failed { message }
}

/// The name of an ephemeral container can never be used again in its pod, so each one gets a new one.
fn new_name() -> String {
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    format!("debugger-{:x}", now.unwrap_or_default().as_millis())
}

/// The API server adds it to the ephemeral containers of the pod, which it merges by name.
fn patch(name: &str, target: &str, image: &str) -> Value {
    json!({ "spec": { "ephemeralContainers": [{
        "name": name,
        "image": image,
        "targetContainerName": target,
        // An idle shell, which waits for an input that never comes: it keeps the container up for the shells of the app.
        "command": ["/bin/sh"],
        "stdin": true,
        "tty": true,
    }] } })
}

async fn wait(pods: &Api<Pod>, pod: &str, name: &str) -> Result<(), ConnectError> {
    let started = async {
        loop {
            if let Some(state) = state(&pods.get(pod).await?, name)
                && let Some(outcome) = outcome(state)
            {
                return outcome.map_err(|why| {
                    failed(format!("The debug container {name} did not start: {why}"))
                });
            }
            tokio::time::sleep(POLL).await;
        }
    };
    tokio::time::timeout(START_WAIT, started)
        .await
        .unwrap_or_else(|_| {
            Err(failed(format!(
                "The debug container {name} has not started after {} s. It stays in the pod; once it runs, Shell offers it.",
                START_WAIT.as_secs()
            )))
        })
}

fn state<'a>(pod: &'a Pod, name: &str) -> Option<&'a ContainerState> {
    let statuses = pod.status.as_ref()?.ephemeral_container_statuses.as_ref()?;
    let status = statuses.iter().find(|status| status.name == name)?;
    status.state.as_ref()
}

/// Whether the container runs, or why it will not; None while it is on its way.
fn outcome(state: &ContainerState) -> Option<Result<(), String>> {
    let why = |reason: &Option<String>, message: &Option<String>| {
        let parts = [reason.as_deref(), message.as_deref()];
        parts.into_iter().flatten().collect::<Vec<_>>().join(": ")
    };
    if state.running.is_some() {
        return Some(Ok(()));
    }
    if let Some(ended) = &state.terminated {
        let why = why(&ended.reason, &ended.message);
        return Some(Err(format!("{why} (exit {})", ended.exit_code)));
    }
    let waiting = state.waiting.as_ref()?;
    match waiting.reason.as_deref() {
        None | Some("ContainerCreating" | "PodInitializing") => None,
        // The kubelet tries again, but an image it cannot pull rarely comes on its own.
        Some(_) => Some(Err(why(&waiting.reason, &waiting.message))),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::snapshot::fake;

    /// A pod whose debug container `d` goes through `states`, the last of which stays.
    async fn waited(states: Vec<Value>) -> Result<(), ConnectError> {
        let states = Mutex::new(states);
        let (client, _) = fake::server(move |uri| {
            assert_eq!(
                uri.trim_end_matches('?'),
                "/api/v1/namespaces/shop/pods/api-1"
            );
            let mut states = states.lock().unwrap();
            let state = if states.len() > 1 {
                states.remove(0)
            } else {
                states[0].clone()
            };
            let status = |name: &str, state: Value| json!({ "name": name, "image": "", "imageID": "", "ready": false, "restartCount": 0, "state": state });
            Ok(
                json!({ "metadata": { "name": "api-1" }, "status": { "ephemeralContainerStatuses": [
                status("older", json!({ "terminated": { "exitCode": 0 } })),
                status("d", state),
            ] } }),
            )
        });
        wait(&Api::namespaced(client, "shop"), "api-1", "d").await
    }

    #[tokio::test(start_paused = true)]
    async fn waits_until_the_container_runs() {
        let creating = json!({ "waiting": { "reason": "ContainerCreating" } });
        let running = json!({ "running": { "startedAt": "2026-12-01T00:00:00Z" } });
        assert_eq!(
            waited(vec![Value::Null, creating.clone(), running]).await,
            Ok(())
        );
        let Err(ConnectError::Failed { message }) = waited(vec![creating]).await else {
            panic!("it never runs");
        };
        assert!(message.contains("has not started after 180 s"), "{message}");
    }

    #[tokio::test(start_paused = true)]
    async fn says_why_the_container_does_not_start() {
        let refused = |state| async {
            match waited(vec![state]).await {
                Err(ConnectError::Failed { message }) => message,
                other => panic!("{other:?}"),
            }
        };
        assert_eq!(
            refused(json!({ "waiting": { "reason": "ErrImagePull", "message": "not found" } }))
                .await,
            "The debug container d did not start: ErrImagePull: not found"
        );
        let no_shell = json!({ "terminated": { "exitCode": 128, "reason": "StartError", "message": "exec: \"/bin/sh\": no such file" } });
        assert_eq!(
            refused(no_shell).await,
            "The debug container d did not start: StartError: exec: \"/bin/sh\": no such file (exit 128)"
        );
    }

    #[test]
    fn asks_for_the_image_beside_the_target() {
        let patch = patch("debugger-1", "api", "busybox:1.37");
        let container = &patch["spec"]["ephemeralContainers"][0];
        assert_eq!(container["targetContainerName"], "api");
        assert_eq!(container["image"], "busybox:1.37");
        let valid = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
        assert!(new_name().chars().all(valid) && new_name().len() <= 63);
    }
}
