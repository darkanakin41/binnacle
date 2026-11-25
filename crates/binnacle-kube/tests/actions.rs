//! Integration tests of the write actions against the k3d cluster; see tests/auth.rs for how `make it` runs them.
//! They act only on objects they create: a namespace of their own, and a fake node no kubelet runs, so a drain never
//! touches the k3d node.
use std::panic::AssertUnwindSafe;
use std::time::Duration;

use binnacle_kube::actions::{cordon, delete, drain, restart, scale};
use binnacle_kube::{ConnectError, Kind, Kubeconfig, client};
use futures::FutureExt;
use k8s_openapi::api::apps::v1::{DaemonSet, Deployment};
use k8s_openapi::api::core::v1::{Namespace, Node, Pod, ServiceAccount};
use k8s_openapi::api::policy::v1::PodDisruptionBudget;
use kube::Client;
use kube::api::{Api, DeleteParams, ListParams, Patch, PatchParams, PostParams, ResourceExt};
use kube::core::ApiResource;
use serde_json::json;

async fn k3d() -> Client {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap()
}

/// The process id repeats from one container to the next, and a failed test leaves its objects behind.
fn unique(prefix: &str) -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    format!("{prefix}-{}", now.unwrap().as_millis())
}

fn kind<K: kube::Resource<DynamicType = ()>>(namespaced: bool) -> Kind {
    Kind {
        resource: ApiResource::erase::<K>(&()),
        namespaced,
    }
}

async fn create<K>(api: &Api<K>, value: serde_json::Value) -> K
where
    K: kube::Resource + Clone + serde::de::DeserializeOwned + serde::Serialize + std::fmt::Debug,
{
    let object: K = serde_json::from_value(value).unwrap();
    api.create(&PostParams::default(), &object).await.unwrap()
}

async fn namespace(client: &Client, name: &str, labels: serde_json::Value) {
    create(
        &Api::<Namespace>::all(client.clone()),
        json!({ "metadata": { "name": name, "labels": labels } }),
    )
    .await;
    // The API server refuses a pod until a controller creates the namespace's default ServiceAccount.
    let accounts = Api::<ServiceAccount>::namespaced(client.clone(), name);
    eventually("the default ServiceAccount exists", async || {
        accounts.get_opt("default").await.unwrap().is_some()
    })
    .await;
}

/// Polls `check` every 500 ms for 60 s.
async fn eventually<F: AsyncFnMut() -> bool>(what: &str, mut check: F) {
    for _ in 0..120 {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    panic!("{what} within 60 s");
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn scales_restarts_and_deletes_a_deployment() {
    let client = k3d().await;
    let ns = unique("binnacle-it-actions");
    namespace(&client, &ns, json!({})).await;
    let deployments = Api::<Deployment>::namespaced(client.clone(), &ns);
    create(
        &deployments,
        json!({
            "metadata": { "name": "web" },
            "spec": {
                "replicas": 1,
                "selector": { "matchLabels": { "app": "web" } },
                "template": {
                    "metadata": { "labels": { "app": "web" } },
                    // Never pulled: uppercase is not valid in an image reference.
                    "spec": { "containers": [{ "name": "main", "image": "e2e/INVALID" }] }
                }
            }
        }),
    )
    .await;
    let deployment = kind::<Deployment>(true);

    scale(&client, &deployment, &ns, "web", 3).await.unwrap();
    let spec = deployments.get("web").await.unwrap().spec.unwrap();
    assert_eq!(spec.replicas, Some(3));
    scale(&client, &deployment, &ns, "web", 0).await.unwrap();
    assert_eq!(
        deployments.get("web").await.unwrap().spec.unwrap().replicas,
        Some(0)
    );

    restart(&client, &deployment, &ns, "web").await.unwrap();
    let template = deployments.get("web").await.unwrap().spec.unwrap().template;
    let annotations = template.metadata.unwrap().annotations.unwrap();
    assert!(
        annotations.contains_key("kubectl.kubernetes.io/restartedAt"),
        "{annotations:?}"
    );

    delete(&client, &deployment, &ns, "web").await.unwrap();
    eventually("the deployment is gone", async || {
        deployments.get_opt("web").await.unwrap().is_none()
    })
    .await;

    let error = scale(&client, &deployment, &ns, "web", 1)
        .await
        .unwrap_err();
    assert!(
        matches!(&error, ConnectError::Failed { message } if message.contains("not found")),
        "{error:?}"
    );
    delete(&client, &kind::<Namespace>(false), "", &ns)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn cordons_uncordons_and_drains_a_fake_node_within_its_disruption_budget() {
    let client = k3d().await;
    remove_drain_fakes(&client).await;
    let outcome = AssertUnwindSafe(cordon_and_drain(client.clone()))
        .catch_unwind()
        .await;
    remove_drain_fakes(&client).await;
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

/// Labels the fake node and the namespace of the drain test, so that any run removes what a failed one left.
const DRAIN_FAKES: &str = "binnacle.dev/it=drain";

/// Deletes the fake nodes and namespaces of the drain test, and waits until the nodes are gone, as other tests count
/// the nodes. The pod garbage collector removes the pods of a deleted node.
async fn remove_drain_fakes(client: &Client) {
    let fakes = ListParams::default().labels(DRAIN_FAKES);
    let nodes = Api::<Node>::all(client.clone());
    let namespaces = Api::<Namespace>::all(client.clone());
    for node in nodes.list(&fakes).await.unwrap() {
        nodes
            .delete(&node.name_any(), &DeleteParams::default())
            .await
            .unwrap();
    }
    for namespace in namespaces.list(&fakes).await.unwrap() {
        if namespace.metadata.deletion_timestamp.is_none() {
            namespaces
                .delete(&namespace.name_any(), &DeleteParams::default())
                .await
                .unwrap();
        }
    }
    eventually("the fake nodes are gone", async || {
        nodes.list(&fakes).await.unwrap().items.is_empty()
    })
    .await;
}

async fn cordon_and_drain(client: Client) {
    let node = unique("binnacle-it-node");
    let ns = unique("binnacle-it-drain");
    let nodes = Api::<Node>::all(client.clone());
    create(
        &nodes,
        json!({ "metadata": { "name": node, "labels": { "kubernetes.io/hostname": node, "binnacle.dev/it": "drain" } } }),
    )
    .await;
    // The scheduler places the DaemonSet pod only on a node with room for pods.
    let room = json!({ "pods": "10", "cpu": "1", "memory": "1Gi" });
    nodes
        .patch_status(
            &node,
            &PatchParams::default(),
            &Patch::Merge(json!({ "status": { "capacity": room, "allocatable": room } })),
        )
        .await
        .unwrap();
    namespace(&client, &ns, json!({ "binnacle.dev/it": "drain" })).await;
    let pods = Api::<Pod>::namespaced(client.clone(), &ns);
    let on_node = |name: &str, app: &str| {
        json!({
            "metadata": { "name": name, "labels": { "app": app } },
            "spec": {
                "nodeName": node,
                "terminationGracePeriodSeconds": 0,
                "containers": [{ "name": "main", "image": "e2e/INVALID" }]
            }
        })
    };
    create(&pods, on_node("free", "free")).await;
    create(&pods, on_node("guarded", "guarded")).await;
    // The eviction API skips the budget of a pending pod; no kubelet runs this one, so the test says it runs.
    pods.patch_status(
        "guarded",
        &PatchParams::default(),
        &Patch::Merge(json!({ "status": { "phase": "Running" } })),
    )
    .await
    .unwrap();
    let budgets = Api::<PodDisruptionBudget>::namespaced(client.clone(), &ns);
    create(
        &budgets,
        json!({
            "metadata": { "name": "guarded" },
            "spec": { "minAvailable": 1, "selector": { "matchLabels": { "app": "guarded" } } }
        }),
    )
    .await;
    // Until the disruption controller counts the pod, the eviction API refuses it as "still being processed" with a
    // Retry-After of 10 s, not by the budget this test means.
    eventually("the budget counts the guarded pod", async || {
        let budget = budgets.get("guarded").await.unwrap();
        budget.status.is_some_and(|status| {
            status.observed_generation == budget.metadata.generation
                && status.expected_pods == 1
                && status.disruptions_allowed == 0
        })
    })
    .await;
    create(
        &Api::<DaemonSet>::namespaced(client.clone(), &ns),
        json!({
            "metadata": { "name": "agent" },
            "spec": {
                "selector": { "matchLabels": { "app": "agent" } },
                "template": {
                    "metadata": { "labels": { "app": "agent" } },
                    "spec": {
                        "nodeSelector": { "kubernetes.io/hostname": node },
                        "tolerations": [{ "operator": "Exists" }],
                        "containers": [{ "name": "main", "image": "e2e/INVALID" }]
                    }
                }
            }
        }),
    )
    .await;
    let daemon_pod = async || {
        pods.list(&Default::default())
            .await
            .unwrap()
            .items
            .into_iter()
            .find(|pod| {
                pod.metadata.name.as_ref().unwrap().starts_with("agent-")
                    && pod.spec.as_ref().unwrap().node_name.as_deref() == Some(node.as_str())
            })
    };
    eventually("the DaemonSet pod is on the fake node", async || {
        daemon_pod().await.is_some()
    })
    .await;
    let unschedulable =
        async || nodes.get(&node).await.unwrap().spec.unwrap().unschedulable == Some(true);

    cordon(&client, &node, true).await.unwrap();
    assert!(unschedulable().await);
    cordon(&client, &node, false).await.unwrap();
    assert!(!unschedulable().await);

    // The patience bounds every eviction of the drain, so on a busy cluster it must also cover the free pod's.
    let error = drain(&client, &node, Duration::from_secs(15))
        .await
        .unwrap_err();
    assert!(
        matches!(&error, ConnectError::Failed { message }
            if message.contains(&format!("{ns}/guarded")) && !message.contains("free")),
        "{error:?}"
    );
    assert!(unschedulable().await, "a drain cordons the node first");
    let gone_or_going =
        |pod: Option<Pod>| pod.is_none_or(|pod| pod.metadata.deletion_timestamp.is_some());
    assert!(
        gone_or_going(pods.get_opt("free").await.unwrap()),
        "the free pod is evicted"
    );
    let guarded = pods.get("guarded").await.unwrap();
    assert!(
        guarded.metadata.deletion_timestamp.is_none(),
        "the budget keeps the guarded pod"
    );
    let daemon = daemon_pod()
        .await
        .expect("the drain leaves the DaemonSet pod");
    assert!(daemon.metadata.deletion_timestamp.is_none());

    // Without its budget, the guarded pod goes too, and the drain succeeds.
    budgets
        .delete("guarded", &DeleteParams::default())
        .await
        .unwrap();
    drain(&client, &node, Duration::from_secs(30))
        .await
        .unwrap();
    assert!(gone_or_going(pods.get_opt("guarded").await.unwrap()));
}
