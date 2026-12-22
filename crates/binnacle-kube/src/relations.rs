//! The path a request takes through the objects of a namespace: Deployment, ReplicaSet, Pod, Service, then the Ingress
//! or Traefik IngressRoute that routes to it and the cert-manager Certificate of its TLS Secret, from owner references,
//! selectors and Secret names.
use futures::future::try_join_all;
use kube::Client;
use kube::api::{Api, ListParams};
use kube::core::{ApiResource, DynamicObject, GroupVersionKind, ObjectMeta};
use serde_json::{Value, json};

use crate::ConnectError;

/// The kinds of the path as (group, version, kind, step), owners first; an Ingress and an IngressRoute share a step.
const KINDS: [(&str, &str, &str, usize); 7] = [
    ("apps", "v1", "Deployment", 0),
    ("apps", "v1", "ReplicaSet", 1),
    ("", "v1", "Pod", 2),
    ("", "v1", "Service", 3),
    ("networking.k8s.io", "v1", "Ingress", 4),
    ("traefik.io", "v1alpha1", "IngressRoute", 4),
    ("cert-manager.io", "v1", "Certificate", 5),
];
const STEPS: usize = 6;

/// An object of the path, in the namespace of the object in the detail.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Node {
    pub group: String,
    pub kind: String,
    pub name: String,
}

/// Whether `kind` of `group` is on the path, so its detail shows the relations.
pub fn on_path(group: &str, kind: &str) -> bool {
    KINDS.iter().any(|&(g, _, k, _)| g == group && k == kind)
}

/// The path through the object `name` of `kind` in `namespace`, one entry per step, owners first. Lists each kind of the
/// path once in the namespace; a kind the cluster does not serve, such as IngressRoute without Traefik, or the user may
/// not list, is left out.
pub async fn read(
    client: &Client,
    namespace: &str,
    group: &str,
    kind: &str,
    name: &str,
) -> Result<Vec<Vec<Node>>, ConnectError> {
    if !on_path(group, kind) {
        return Ok(Vec::new());
    }
    let lists = KINDS.iter().map(|&(group, version, kind, _)| async move {
        let resource = ApiResource::from_gvk(&GroupVersionKind::gvk(group, version, kind));
        let api = Api::<DynamicObject>::namespaced_with(client.clone(), namespace, &resource);
        let all = ListParams::default();
        // Owners and labels are all the path reads of these.
        let listed = if matches!(kind, "Deployment" | "ReplicaSet" | "Pod") {
            api.list_metadata(&all).await.map(|list| {
                let objects = list.items.into_iter();
                objects
                    .map(|object| on_step(kind, object.metadata, Value::Null))
                    .collect()
            })
        } else {
            api.list(&all).await.map(|list| {
                let objects = list.items.into_iter();
                objects
                    .map(|mut object| on_step(kind, object.metadata, object.data["spec"].take()))
                    .collect()
            })
        };
        match listed {
            Err(kube::Error::Api(status)) if matches!(status.code, 403 | 404) => Ok(Vec::new()),
            listed => listed,
        }
    });
    let objects: Vec<Value> = try_join_all(lists).await?.into_iter().flatten().collect();
    Ok(path(kind, name, &objects))
}

/// What `path` reads of a listed object, whose own `kind` the list leaves out.
fn on_step(kind: &str, metadata: ObjectMeta, spec: Value) -> Value {
    let mut object = json!({
        "kind": kind,
        "metadata": {
            "name": metadata.name,
            "namespace": metadata.namespace,
            "uid": metadata.uid,
            "labels": metadata.labels,
            "ownerReferences": metadata.owner_references,
        },
    });
    // Moved in, as `json!` would copy it.
    object["spec"] = spec;
    object
}

/// The path through the object `name` of `kind` among `objects`, each with its kind set: from it, owner references and
/// selectors lead up to the Deployment and down to the Ingress, one step at a time. The steps are owners first, and
/// only the object itself stands for its own step.
pub fn path(kind: &str, name: &str, objects: &[Value]) -> Vec<Vec<Node>> {
    let step = |object: &Value| {
        KINDS
            .iter()
            .find(|&&(_, _, kind, _)| object["kind"] == kind)
            .map(|&(_, _, _, step)| step)
    };
    let Some(focus) = objects
        .iter()
        .find(|object| object["kind"] == kind && object["metadata"]["name"] == name)
    else {
        return Vec::new();
    };
    let at = step(focus).unwrap_or_default();
    let mut steps: Vec<Vec<&Value>> = vec![Vec::new(); STEPS];
    steps[at].push(focus);
    for upper in (0..at).rev() {
        steps[upper] = objects
            .iter()
            .filter(|object| step(object) == Some(upper))
            .filter(|object| steps[upper + 1].iter().any(|lower| leads_to(object, lower)))
            .collect();
    }
    for lower in at + 1..steps.len() {
        steps[lower] = objects
            .iter()
            .filter(|object| step(object) == Some(lower))
            .filter(|object| steps[lower - 1].iter().any(|upper| leads_to(upper, object)))
            .collect();
    }
    steps
        .into_iter()
        .filter(|objects| !objects.is_empty())
        .map(|objects| objects.into_iter().map(node).collect())
        .collect()
}

/// Whether `upper` leads to `lower` one step down the path: it owns it, selects it, routes to it, or serves the TLS
/// Secret it issues.
fn leads_to(upper: &Value, lower: &Value) -> bool {
    let name = &upper["metadata"]["name"];
    match lower["kind"].as_str() {
        Some("ReplicaSet" | "Pod") => items(&lower["metadata"]["ownerReferences"])
            .any(|owner| owner["uid"] == upper["metadata"]["uid"]),
        // A Service without a selector selects no pod.
        Some("Service") => lower["spec"]["selector"]
            .as_object()
            .is_some_and(|selector| {
                !selector.is_empty()
                    && selector
                        .iter()
                        .all(|(key, value)| &upper["metadata"]["labels"][key] == value)
            }),
        Some("Ingress") => {
            let spec = &lower["spec"];
            std::iter::once(&spec["defaultBackend"])
                .chain(
                    items(&spec["rules"])
                        .flat_map(|rule| items(&rule["http"]["paths"]))
                        .map(|path| &path["backend"]),
                )
                .any(|backend| &backend["service"]["name"] == name)
        }
        Some("IngressRoute") => items(&lower["spec"]["routes"])
            .flat_map(|route| items(&route["services"]))
            .any(|service| {
                &service["name"] == name
                    && service["kind"].as_str().unwrap_or("Service") == "Service"
                    && service["namespace"]
                        .as_str()
                        .is_none_or(|namespace| upper["metadata"]["namespace"] == namespace)
            }),
        Some("Certificate") => {
            let secret = &lower["spec"]["secretName"];
            secret.is_string()
                && match upper["kind"].as_str() {
                    Some("Ingress") => {
                        items(&upper["spec"]["tls"]).any(|tls| &tls["secretName"] == secret)
                    }
                    Some("IngressRoute") => &upper["spec"]["tls"]["secretName"] == secret,
                    _ => false,
                }
        }
        _ => false,
    }
}

fn items(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

fn node(object: &Value) -> Node {
    let (group, _, kind, _) = KINDS
        .iter()
        .find(|&&(_, _, kind, _)| object["kind"] == kind)
        .copied()
        .unwrap_or_default();
    Node {
        group: group.into(),
        kind: kind.into(),
        name: object["metadata"]["name"]
            .as_str()
            .unwrap_or_default()
            .into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot::fake;

    fn owned(kind: &str, name: &str, owner: &str, labels: Value) -> Value {
        json!({ "kind": kind, "metadata": {
            "name": name, "namespace": "apps", "uid": name, "labels": labels,
            "ownerReferences": [{ "uid": owner }],
        } })
    }

    /// web and its old ReplicaSet, two pods, a Service and an Ingress to them, an IngressRoute to the Service, the
    /// Certificates of their TLS Secrets and one of no route, and another app with its own pod and Service.
    fn objects() -> Vec<Value> {
        let web = json!({ "app": "web" });
        vec![
            owned("Deployment", "web", "", json!({})),
            owned("ReplicaSet", "web-new", "web", json!({})),
            owned("ReplicaSet", "web-old", "web", json!({})),
            owned("Pod", "web-a", "web-new", web.clone()),
            owned("Pod", "web-b", "web-new", web),
            owned("Pod", "db-0", "db", json!({ "app": "db" })),
            json!({ "kind": "Service", "metadata": { "name": "web", "namespace": "apps" }, "spec": { "selector": { "app": "web" } } }),
            json!({ "kind": "Service", "metadata": { "name": "db", "namespace": "apps" }, "spec": { "selector": { "app": "db" } } }),
            json!({ "kind": "Service", "metadata": { "name": "external", "namespace": "apps" }, "spec": {} }),
            json!({ "kind": "Ingress", "metadata": { "name": "web" }, "spec": {
                "rules": [{ "http": { "paths": [{ "backend": { "service": { "name": "web" } } }] } }],
                "tls": [{ "hosts": ["web.home.arpa"], "secretName": "web-tls" }],
            } }),
            json!({ "kind": "Ingress", "metadata": { "name": "fallback" }, "spec": {
                "defaultBackend": { "service": { "name": "db" } },
            } }),
            json!({ "kind": "IngressRoute", "metadata": { "name": "web-route" }, "spec": {
                "routes": [{ "services": [{ "name": "web" }, { "name": "web", "kind": "TraefikService" }] }],
                "tls": { "secretName": "route-tls" },
            } }),
            json!({ "kind": "Certificate", "metadata": { "name": "web-tls" }, "spec": { "secretName": "web-tls" } }),
            json!({ "kind": "Certificate", "metadata": { "name": "route" }, "spec": { "secretName": "route-tls" } }),
            json!({ "kind": "Certificate", "metadata": { "name": "unused" }, "spec": { "secretName": "other-tls" } }),
            json!({ "kind": "IngressRoute", "metadata": { "name": "elsewhere" }, "spec": {
                "routes": [{ "services": [{ "name": "web", "namespace": "other" }] }],
            } }),
        ]
    }

    fn names(path: &[Vec<Node>]) -> Vec<Vec<String>> {
        path.iter()
            .map(|step| {
                step.iter()
                    .map(|node| format!("{}/{}", node.kind, node.name))
                    .collect()
            })
            .collect()
    }

    #[tokio::test]
    async fn asks_for_the_metadata_only_of_the_kinds_it_reads_owners_and_labels_of() {
        let (client, requests) = fake::server(|uri| {
            let resource = uri.split('?').next().unwrap().rsplit('/').next().unwrap();
            // Traefik is not installed.
            if resource == "ingressroutes" {
                return Err(404);
            }
            let items: Vec<Value> = objects()
                .into_iter()
                .filter(|object| {
                    let kind = object["kind"].as_str().unwrap().to_lowercase();
                    resource == format!("{kind}s") || resource == format!("{kind}es")
                })
                .map(|mut object| {
                    object.as_object_mut().unwrap().remove("kind");
                    for owner in object["metadata"]["ownerReferences"].as_array_mut().into_iter().flatten() {
                        *owner = json!({ "apiVersion": "apps/v1", "kind": "Owner", "name": "o", "uid": owner["uid"] });
                    }
                    object
                })
                .collect();
            Ok(json!({ "apiVersion": "v1", "kind": "List", "metadata": {}, "items": items }))
        });
        let path = read(&client, "apps", "", "Service", "web").await.unwrap();
        assert_eq!(
            names(&path),
            [
                vec!["Deployment/web"],
                vec!["ReplicaSet/web-new"],
                vec!["Pod/web-a", "Pod/web-b"],
                vec!["Service/web"],
                vec!["Ingress/web"],
                vec!["Certificate/web-tls"],
            ]
        );
        let requests = requests.lock().unwrap();
        assert_eq!(requests.uris.len(), KINDS.len());
        let mut metadata: Vec<_> = requests
            .metadata_only
            .iter()
            .map(|uri| uri.split('?').next().unwrap().rsplit('/').next().unwrap())
            .collect();
        metadata.sort_unstable();
        assert_eq!(metadata, ["deployments", "pods", "replicasets"]);
    }

    #[test]
    fn follows_a_deployment_down_to_its_ingresses() {
        assert_eq!(
            names(&path("Deployment", "web", &objects())),
            [
                vec!["Deployment/web"],
                vec!["ReplicaSet/web-new", "ReplicaSet/web-old"],
                vec!["Pod/web-a", "Pod/web-b"],
                vec!["Service/web"],
                vec!["Ingress/web", "IngressRoute/web-route"],
                vec!["Certificate/web-tls", "Certificate/route"],
            ]
        );
    }

    #[test]
    fn follows_a_service_up_to_its_deployment_and_down_to_its_ingresses() {
        assert_eq!(
            names(&path("Service", "web", &objects())),
            [
                vec!["Deployment/web"],
                vec!["ReplicaSet/web-new"],
                vec!["Pod/web-a", "Pod/web-b"],
                vec!["Service/web"],
                vec!["Ingress/web", "IngressRoute/web-route"],
                vec!["Certificate/web-tls", "Certificate/route"],
            ]
        );
    }

    #[test]
    fn follows_a_certificate_up_to_the_route_that_serves_its_secret() {
        assert_eq!(
            names(&path("Certificate", "route", &objects())),
            [
                vec!["Deployment/web"],
                vec!["ReplicaSet/web-new"],
                vec!["Pod/web-a", "Pod/web-b"],
                vec!["Service/web"],
                vec!["IngressRoute/web-route"],
                vec!["Certificate/route"],
            ]
        );
        assert_eq!(
            names(&path("Certificate", "unused", &objects())),
            [vec!["Certificate/unused"]]
        );
        assert!(on_path("cert-manager.io", "Certificate"));
    }

    #[test]
    fn a_pod_shows_only_itself_at_its_step() {
        assert_eq!(names(&path("Pod", "web-a", &objects()))[2], ["Pod/web-a"]);
        let path = path("Pod", "db-0", &objects());
        // Its owner is not listed, as a StatefulSet is not on the path.
        assert_eq!(
            names(&path),
            [
                vec!["Pod/db-0"],
                vec!["Service/db"],
                vec!["Ingress/fallback"]
            ]
        );
        assert_eq!(
            path[2][0],
            Node {
                group: "networking.k8s.io".into(),
                kind: "Ingress".into(),
                name: "fallback".into()
            }
        );
    }

    #[test]
    fn a_service_without_a_selector_or_an_unknown_object_has_no_path() {
        assert_eq!(
            names(&path("Service", "external", &objects())),
            [vec!["Service/external"]]
        );
        assert!(path("Service", "gone", &objects()).is_empty());
        assert!(!on_path("", "ConfigMap"));
        assert!(on_path("traefik.io", "IngressRoute"));
    }
}
