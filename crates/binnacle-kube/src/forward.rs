//! Port-forwards: a local port on 127.0.0.1 whose connections each go through a pod of the target. A Service target
//! picks a ready pod for each new connection, so the forward follows its pods when they restart.
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use k8s_openapi::api::core::v1::{Pod, Service, ServicePort};
use k8s_openapi::apimachinery::pkg::util::intstr::IntOrString;
use kube::Client;
use kube::api::{Api, ListParams, ResourceExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::{JoinHandle, JoinSet};

use crate::ConnectError;

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum TargetKind {
    Pod,
    Service,
}

/// `port` of a pod, or a port of a Service, which the Service maps to a port of its pods.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Target {
    pub namespace: String,
    pub kind: TargetKind,
    pub name: String,
    pub port: u16,
}

/// The pod the last connection went through, and why the last one failed, if it did.
#[derive(Clone, Debug, Default, serde::Serialize)]
pub struct Status {
    pub pod: Option<String>,
    pub error: Option<String>,
}

/// One forward. Dropping it closes the local port and every connection through it.
pub struct Forward {
    pub local_port: u16,
    status: Arc<Mutex<Status>>,
    task: JoinHandle<()>,
    /// The forward tasks still running: the listener and one per open connection.
    pub live: Arc<AtomicUsize>,
}

impl Forward {
    /// Listens on 127.0.0.1:`local_port`, or a port the system picks for 0, and forwards each connection to `target`.
    /// Never binds another address: the pods would be reachable from the network. Call it inside the Tokio runtime.
    pub async fn start(
        client: &Client,
        target: Target,
        local_port: u16,
    ) -> Result<Self, ConnectError> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, local_port))
            .await
            .map_err(|error| ConnectError::Failed {
                message: if error.kind() == std::io::ErrorKind::AddrInUse {
                    format!("Port {local_port} is already used on this computer")
                } else {
                    error.to_string()
                },
            })?;
        let local_port = listener.local_addr()?.port();
        let live = Arc::new(AtomicUsize::new(0));
        let status = Arc::new(Mutex::new(Status::default()));
        let running = Running::count(&live);
        let (client, shared, counter) = (client.clone(), status.clone(), live.clone());
        let task = tokio::spawn(async move {
            let _running = running;
            // Dropped with the task, which aborts every connection.
            let mut connections = JoinSet::new();
            loop {
                tokio::select! {
                    accepted = listener.accept() => {
                        let Ok((socket, _)) = accepted else { continue };
                        let running = Running::count(&counter);
                        let (client, target, status) = (client.clone(), target.clone(), shared.clone());
                        connections.spawn(async move {
                            let _running = running;
                            if let Err(error) = relay(&client, &target, socket, &status).await {
                                status.lock().unwrap().error = Some(error);
                            }
                        });
                    }
                    Some(_) = connections.join_next() => {}
                }
            }
        });
        Ok(Self {
            local_port,
            status,
            task,
            live,
        })
    }

    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }

    /// Closes the forward and waits until its port is free again, which dropping it does not.
    pub async fn stop(mut self) {
        self.task.abort();
        let _ = (&mut self.task).await;
    }
}

impl Drop for Forward {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Copies one local connection to and from the target until either side closes it.
async fn relay(
    client: &Client,
    target: &Target,
    mut socket: TcpStream,
    status: &Mutex<Status>,
) -> Result<(), String> {
    let (pod, port) = match target.kind {
        TargetKind::Pod => (target.name.clone(), target.port),
        TargetKind::Service => ready_pod(client, target).await?,
    };
    let pods = Api::<Pod>::namespaced(client.clone(), &target.namespace);
    let mut forwarder = pods
        .portforward(&pod, &[port])
        .await
        .map_err(|error| format!("pod/{pod}: {error}"))?;
    let mut upstream = forwarder
        .take_stream(port)
        .expect("the forwarder holds the port it was asked for");
    *status.lock().unwrap() = Status {
        pod: Some(pod),
        error: None,
    };
    // Either side closing ends the copy; a reset is how a restarting pod closes it, not an error of the forward.
    let _ = tokio::io::copy_bidirectional(&mut socket, &mut upstream).await;
    Ok(())
}

/// A ready pod the Service selects, and the pod port its port `target.port` maps to.
async fn ready_pod(client: &Client, target: &Target) -> Result<(String, u16), String> {
    let name = &target.name;
    let service = Api::<Service>::namespaced(client.clone(), &target.namespace)
        .get(name)
        .await
        .map_err(|error| format!("svc/{name}: {error}"))?;
    let spec = service.spec.unwrap_or_default();
    let service_port = spec
        .ports
        .unwrap_or_default()
        .into_iter()
        .find(|port| port.port == i32::from(target.port))
        .ok_or_else(|| format!("svc/{name} has no port {}", target.port))?;
    let selector = spec
        .selector
        .filter(|selector| !selector.is_empty())
        .ok_or_else(|| format!("svc/{name} selects no pods"))?;
    let labels: Vec<_> = selector.iter().map(|(k, v)| format!("{k}={v}")).collect();
    let pods = Api::<Pod>::namespaced(client.clone(), &target.namespace)
        .list(&ListParams::default().labels(&labels.join(",")))
        .await
        .map_err(|error| error.to_string())?;
    pods.items
        .iter()
        .filter(|pod| ready(pod))
        .find_map(|pod| Some((pod.name_any(), pod_port(&service_port, pod)?)))
        .ok_or_else(|| format!("no ready pod behind svc/{name}"))
}

fn ready(pod: &Pod) -> bool {
    pod.metadata.deletion_timestamp.is_none()
        && pod
            .status
            .as_ref()
            .and_then(|status| status.conditions.as_ref())
            .is_some_and(|conditions| {
                conditions
                    .iter()
                    .any(|condition| condition.type_ == "Ready" && condition.status == "True")
            })
}

/// The pod port a Service port targets: its number, or the container port of that name.
fn pod_port(service_port: &ServicePort, pod: &Pod) -> Option<u16> {
    let port = match &service_port.target_port {
        None => service_port.port,
        Some(IntOrString::Int(port)) => *port,
        Some(IntOrString::String(name)) => {
            pod.spec
                .as_ref()?
                .containers
                .iter()
                .flat_map(|container| container.ports.iter().flatten())
                .find(|port| port.name.as_ref() == Some(name))?
                .container_port
        }
    };
    u16::try_from(port).ok()
}

/// A free local port for a forward to `remote`: the same number, or 8000 more under 1024 (80 becomes 8080), else the
/// next free one after it, else one the system picks.
pub fn suggest_port(remote: u16) -> u16 {
    let preferred = if remote < 1024 { remote + 8000 } else { remote };
    (preferred..=preferred.saturating_add(100))
        .chain([0])
        .find_map(|port| {
            std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port))
                .ok()?
                .local_addr()
                .ok()
        })
        .map_or(0, |address| address.port())
}

/// Counts a forward task while it runs.
struct Running(Arc<AtomicUsize>);

impl Running {
    fn count(live: &Arc<AtomicUsize>) -> Self {
        live.fetch_add(1, Ordering::SeqCst);
        Self(live.clone())
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_a_service_port_to_the_pod_port_by_number_or_name() {
        let pod: Pod = serde_json::from_value(serde_json::json!({
            "spec": { "containers": [{ "name": "main", "ports": [{ "name": "http", "containerPort": 8080 }] }] },
        }))
        .unwrap();
        let port = |target: Option<IntOrString>| ServicePort {
            port: 80,
            target_port: target,
            ..Default::default()
        };
        assert_eq!(pod_port(&port(None), &pod), Some(80));
        assert_eq!(
            pod_port(&port(Some(IntOrString::Int(9000))), &pod),
            Some(9000)
        );
        assert_eq!(
            pod_port(&port(Some(IntOrString::String("http".into()))), &pod),
            Some(8080)
        );
        assert_eq!(
            pod_port(&port(Some(IntOrString::String("grpc".into()))), &pod),
            None
        );
    }

    #[test]
    fn suggests_a_free_port_past_a_taken_one() {
        let taken = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = taken.local_addr().unwrap().port();
        let suggested = suggest_port(port);
        assert_ne!(suggested, port);
        assert!(std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, suggested)).is_ok());
        assert!(suggest_port(80) >= 1024, "never a privileged port");
    }

    #[tokio::test]
    async fn a_stopped_forward_frees_its_port() {
        let client =
            Client::try_from(kube::Config::new("http://127.0.0.1:1".parse().unwrap())).unwrap();
        let target = Target {
            namespace: "apps".into(),
            kind: TargetKind::Pod,
            name: "web".into(),
            port: 80,
        };
        let forward = Forward::start(&client, target, 0).await.unwrap();
        let port = forward.local_port;

        forward.stop().await;

        assert!(std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok());
    }
}
