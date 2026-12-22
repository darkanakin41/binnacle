//! Argo CD Applications, read through the Kubernetes API: their list columns and sync policy, and their Refresh and
//! Sync, written through it too. Kubernetes RBAC on Applications applies to both; Argo CD projects and roles do not.
use kube::Client;
use kube::api::{Api, Patch, PatchParams, PostParams};
use kube::core::{ApiResource, DynamicObject};
use serde_json::{Value, json};

use crate::ConnectError;

pub const GROUP: &str = "argoproj.io";
/// The list column of an Application's sync status, Synced or OutOfSync.
pub const SYNC: &str = "Sync";

pub fn application() -> ApiResource {
    ApiResource {
        group: GROUP.into(),
        version: "v1alpha1".into(),
        api_version: format!("{GROUP}/v1alpha1"),
        kind: "Application".into(),
        plural: "applications".into(),
    }
}

pub fn is_application(resource: &ApiResource) -> bool {
    resource.group == GROUP && resource.kind == "Application"
}

/// Has Argo CD compare the Application with Git now, as `argocd app get --refresh` does: the controller refreshes an
/// Application that carries this annotation, then removes it (argo-cd v3.6.2,
/// pkg/apis/application/v1alpha1/application_annotations.go `AnnotationKeyRefresh`; the values are `RefreshTypeNormal`
/// and `RefreshTypeHard` in types.go).
pub async fn refresh(client: &Client, namespace: &str, name: &str) -> Result<(), ConnectError> {
    let patch =
        json!({ "metadata": { "annotations": { "argocd.argoproj.io/refresh": "normal" } } });
    Api::<DynamicObject>::namespaced_with(client.clone(), namespace, &application())
        .patch(name, &PatchParams::default(), &Patch::Merge(&patch))
        .await?;
    Ok(())
}

/// Has Argo CD sync the Application to its target revision, as `argocd app sync` does: it sets the `operation` field the
/// controller runs, and clears the state of the last one, unless an operation is already set (argo-cd v3.6.2,
/// util/argo/argo.go `SetAppOperation`). The operation is the one docs/user-guide/sync-kubectl.md shows. A replace, so
/// a write since the read is not overwritten: a conflict reads the Application again, as `SetAppOperation` does.
pub async fn sync(client: &Client, namespace: &str, name: &str) -> Result<(), ConnectError> {
    let api = Api::<DynamicObject>::namespaced_with(client.clone(), namespace, &application());
    loop {
        let mut app = api.get(name).await?;
        if !app.data["operation"].is_null() {
            return Err(ConnectError::Failed {
                message: "another operation is already in progress".into(),
            });
        }
        let mut sync = json!({ "syncStrategy": { "hook": {} } });
        // The controller of Argo CD v3.6.2 reads the sync options, such as CreateNamespace, from the operation only.
        let options = &app.data["spec"]["syncPolicy"]["syncOptions"];
        if !options.is_null() {
            sync["syncOptions"] = options.clone();
        }
        app.data["operation"] = json!({ "initiatedBy": { "username": "binnacle" }, "sync": sync });
        if let Some(status) = app.data["status"].as_object_mut() {
            status.remove("operationState");
        }
        match api.replace(name, &PostParams::default(), &app).await {
            Err(kube::Error::Api(status)) if status.code == 409 => continue,
            replaced => return replaced.map(|_| ()).map_err(Into::into),
        }
    }
}

/// Whether Argo CD syncs the Application when Git changes, and whether it also reverts a change made on the cluster.
pub fn sync_policy(application: &Value) -> (bool, bool) {
    let automated = &application["spec"]["syncPolicy"]["automated"];
    // Argo CD 3 can keep the automated block and turn it off with `enabled: false`.
    let on = automated.is_object() && automated["enabled"] != false;
    (on, on && automated["selfHeal"] == true)
}

/// Where the manifests of an Application live, as its spec writes it.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub repo_url: String,
    /// The folder in the repository, empty for its root.
    pub path: String,
    /// A branch, a tag, a commit or a range of versions; empty for the default branch.
    pub revision: String,
}

/// The one Git source of the Application; None with several, a Helm repository, or manifests that Argo CD hydrates from
/// another folder.
pub fn git_source(application: &Value) -> Option<Source> {
    let spec = &application["spec"];
    if !spec["sourceHydrator"].is_null() {
        return None;
    }
    // Argo CD reads `sources` rather than `source` when it holds any.
    let source = match spec["sources"].as_array().map(Vec::as_slice) {
        None | Some([]) => &spec["source"],
        Some([one]) => one,
        Some(_) => return None,
    };
    let text = |field: &str| source[field].as_str().unwrap_or_default().to_owned();
    if !text("chart").is_empty() {
        return None;
    }
    Some(Source {
        repo_url: source["repoURL"].as_str()?.to_owned(),
        path: text("path"),
        revision: text("targetRevision"),
    })
}

/// Replaces the columns of a Table of Applications read with their object (`includeObject=Object`): the CRD prints
/// neither the destination, the last sync nor the sync policy, and hides the project and revision. The health goes
/// in a Status column, which `health::evaluate` reads and the lists sort problems first by. Each row keeps only the
/// object's metadata, as its status lists every resource the Application manages.
pub(crate) fn set_columns(table: &mut Value) {
    if table["columnDefinitions"]
        .as_array()
        .is_some_and(|columns| !columns.is_empty())
    {
        let column = |name: &str, format: &str| json!({ "name": name, "type": "string", "format": format, "priority": 0 });
        table["columnDefinitions"] = json!([
            column("Name", "name"),
            column("Status", ""),
            column(SYNC, ""),
            column("Project", ""),
            column("Destination", ""),
            column("Revision", ""),
            column("Last sync", "date-time"),
            column("Sync policy", ""),
            { "name": "Age", "type": "date", "format": "", "priority": 0 },
        ]);
    }
    for row in table["rows"].as_array_mut().into_iter().flatten() {
        let object = row["object"].take();
        row["cells"] = cells(&object);
        row["object"] = json!({ "metadata": object["metadata"] });
    }
}

fn cells(application: &Value) -> Value {
    let (spec, status) = (&application["spec"], &application["status"]);
    // A multi-source Application lists its sources and their revisions.
    let first = |single: &Value, many: &Value| {
        if single.is_null() {
            many[0].clone()
        } else {
            single.clone()
        }
    };
    let source = first(&spec["source"], &spec["sources"]);
    let revision = first(&status["sync"]["revision"], &status["sync"]["revisions"]);
    let revision = revision.as_str().unwrap_or_default();
    // A Git commit shows short, as Argo CD does; a chart version shows whole.
    let short = if revision.len() == 40 && revision.bytes().all(|b| b.is_ascii_hexdigit()) {
        &revision[..7]
    } else {
        revision
    };
    let revision = [short, source["targetRevision"].as_str().unwrap_or_default()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let destination = &spec["destination"];
    let cluster = destination["name"]
        .as_str()
        .or(destination["server"].as_str())
        .unwrap_or_default();
    let destination = match destination["namespace"].as_str() {
        Some(namespace) if !namespace.is_empty() => format!("{cluster} / {namespace}"),
        _ => cluster.to_owned(),
    };
    let policy = match sync_policy(application) {
        (true, true) => "Auto, self-heal",
        (true, false) => "Auto",
        _ => "Manual",
    };
    json!([
        application["metadata"]["name"],
        status["health"]["status"],
        status["sync"]["status"],
        spec["project"],
        destination,
        revision,
        status["operationState"]["finishedAt"],
        policy,
        application["metadata"]["creationTimestamp"],
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_application_has_a_git_source_only_when_it_is_the_one() {
        let git = json!({ "repoURL": "https://github.com/acme/ops", "path": "apps/web", "targetRevision": "main" });
        let chart = json!({ "repoURL": "https://charts.example.com", "chart": "web", "targetRevision": "1.2.3" });
        let source = |spec: Value| git_source(&json!({ "spec": spec }));
        let found = Some(Source {
            repo_url: "https://github.com/acme/ops".into(),
            path: "apps/web".into(),
            revision: "main".into(),
        });
        assert_eq!(source(json!({ "source": git })), found);
        assert_eq!(source(json!({ "sources": [git] })), found);
        assert_eq!(source(json!({ "source": git, "sources": [] })), found);
        assert_eq!(
            source(json!({ "source": git, "sources": [git, chart] })),
            None
        );
        assert_eq!(source(json!({ "source": chart })), None);
        assert_eq!(source(json!({ "source": git, "sourceHydrator": {} })), None);
        assert_eq!(source(json!({})), None);
    }

    #[test]
    fn lists_an_application_by_its_health_sync_destination_revision_and_policy() {
        let mut table = json!({
            "columnDefinitions": [{ "name": "Name" }, { "name": "Sync Status" }, { "name": "Health Status" }],
            "rows": [{
                "cells": ["web", "OutOfSync", "Degraded"],
                "object": {
                    "metadata": { "name": "web", "namespace": "argocd" },
                    "spec": {
                        "project": "apps",
                        "source": { "targetRevision": "main" },
                        "destination": { "name": "in-cluster", "namespace": "apps" },
                        "syncPolicy": { "automated": { "selfHeal": true } },
                    },
                    "status": {
                        "health": { "status": "Degraded" },
                        "sync": { "status": "OutOfSync", "revision": "9c41b2e0d3f81a92b9e40cf15c7d30e6a2b891c4" },
                        "operationState": { "finishedAt": "2026-11-19T12:00:00Z" },
                        "resources": [{ "kind": "Deployment", "name": "web" }],
                    },
                },
            }],
        });
        set_columns(&mut table);
        let names: Vec<_> = table["columnDefinitions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|column| column["name"].as_str().unwrap())
            .collect();
        assert_eq!(
            names,
            [
                "Name",
                "Status",
                SYNC,
                "Project",
                "Destination",
                "Revision",
                "Last sync",
                "Sync policy",
                "Age"
            ]
        );
        let row = &table["rows"][0];
        assert_eq!(
            row["cells"],
            json!([
                "web",
                "Degraded",
                "OutOfSync",
                "apps",
                "in-cluster / apps",
                "9c41b2e main",
                "2026-11-19T12:00:00Z",
                "Auto, self-heal",
                null
            ])
        );
        assert_eq!(
            row["object"],
            json!({ "metadata": { "name": "web", "namespace": "argocd" } })
        );

        // A watch event's Table has no column definitions; a never synced multi-source app has no status.
        let mut event = json!({
            "columnDefinitions": [],
            "rows": [{ "object": { "metadata": { "name": "chart" }, "spec": {
                "sources": [{ "targetRevision": "1.2.3" }],
                "destination": { "server": "https://kubernetes.default.svc" },
                "syncPolicy": { "automated": { "enabled": false } },
            } } }],
        });
        set_columns(&mut event);
        assert_eq!(event["columnDefinitions"], json!([]));
        assert_eq!(
            event["rows"][0]["cells"],
            json!([
                "chart",
                null,
                null,
                null,
                "https://kubernetes.default.svc",
                "1.2.3",
                null,
                "Manual",
                null
            ])
        );
    }
}
