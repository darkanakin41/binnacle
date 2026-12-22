//! Finds objects by name for the command palette.
use futures::future::try_join_all;
use kube::Client;
use kube::api::{Api, ListParams};
use kube::core::{DynamicObject, Resource};
use serde_json::Value;

use crate::health::Status;
use crate::snapshot::pages;
use crate::store::{Column, Table};
use crate::{ConnectError, Kind, access, traefik};

/// The names of the namespaces of the cluster, sorted, for the namespace picker. Lists metadata only.
pub async fn namespaces(client: &Client) -> Result<Vec<String>, ConnectError> {
    let api: Api<DynamicObject> = Api::all_with(
        client.clone(),
        &kube::core::ApiResource::from_gvk(&kube::core::GroupVersionKind::gvk(
            "",
            "v1",
            "Namespace",
        )),
    );
    let mut names: Vec<String> = api
        .list_metadata(&ListParams::default())
        .await?
        .into_iter()
        .filter_map(|namespace| namespace.metadata.name)
        .collect();
    names.sort();
    Ok(names)
}

/// An object whose name, or an IngressRoute whose host, matched, as the palette lists it.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Found {
    pub group: String,
    pub kind: String,
    /// Empty for a cluster-scoped object.
    pub namespace: String,
    pub name: String,
    /// None for a kind whose rows show no status.
    pub health: Option<Summary>,
    /// The hosts an IngressRoute routes, joined by commas; None for other kinds.
    pub hosts: Option<String>,
}

/// The health of a row as the lists evaluate it, with its short status, such as CrashLoop, Degraded or 0/1 ready.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Summary {
    pub status: Status,
    pub text: String,
}

/// The objects of `kinds` whose name, or IngressRoute host, contains `text`, ignoring case: names that start with it
/// first, then shorter names, at most `limit`. `namespace` narrows the namespaced kinds; `None` searches every
/// namespace. Kinds that RBAC denies a list of, in `namespace` or else the context's, are skipped, and so are lists the
/// server forbids: a Role in one namespace passes that check but not a list in every namespace. Lists Table rows with
/// their metadata, one list per kind, and opens no watch.
// shortcut: lists every object of each kind on each search; read the watch rows instead when a view already watches
// the kind, or page the lists, if large clusters make the palette slow.
pub async fn find(
    client: &Client,
    kinds: &[Kind],
    namespace: Option<&str>,
    text: &str,
    limit: usize,
) -> Result<Vec<Found>, ConnectError> {
    let allowed = access::list_allowed(
        client,
        namespace.unwrap_or(client.default_namespace()),
        kinds,
    )
    .await?;
    let kinds: Vec<_> = kinds
        .iter()
        .zip(allowed)
        .filter_map(|(kind, allowed)| allowed.then_some(kind))
        .collect();
    let lists = try_join_all(kinds.iter().map(|kind| async move {
        let path = DynamicObject::url_path(&kind.resource, namespace.filter(|_| kind.namespaced));
        let mut found = Vec::new();
        pages(client, &kind.resource.kind, &path, "Metadata", |page| {
            found.extend(rows(kind, page))
        })
        .await?;
        Ok::<_, ConnectError>(found)
    }))
    .await?;
    Ok(best(lists.into_iter().flatten(), text, limit))
}

fn rows<'a>(kind: &'a Kind, page: &'a Table) -> impl Iterator<Item = Found> + 'a {
    let columns = page.columns();
    page.rows().zip(page.health(&kind.resource.kind)).map(
        move |((namespace, name, cells), health)| Found {
            group: kind.resource.group.clone(),
            kind: kind.resource.kind.clone(),
            namespace: namespace.into(),
            name: name.into(),
            health: summary(columns, cells, health.label).map(|text| Summary {
                status: health.status,
                text,
            }),
            hosts: cell(columns, cells, traefik::HOSTS).map(Into::into),
        },
    )
}

/// The status cell `health::evaluate` reads first, shortened: the Status, or the label shown instead, or Health Status,
/// else the Ready cell.
fn summary(columns: &[Column], cells: &[Value], label: Option<&str>) -> Option<String> {
    let text = |name| cell(columns, cells, name);
    if let Some(status) = text("Status").or_else(|| text("Health Status")) {
        return Some(
            label
                .unwrap_or(status)
                .replace("CrashLoopBackOff", "CrashLoop"),
        );
    }
    // The Ready cell of a DaemonSet is a number.
    let Some(ready) = text("Ready") else {
        return label.map(Into::into);
    };
    Some(match ready {
        "True" => "Ready".into(),
        "False" => "Not ready".into(),
        progress if progress.contains('/') => format!("{progress} ready"),
        other => other.into(),
    })
}

/// A non-empty text cell of a column `kubectl get` shows.
fn cell<'a>(columns: &[Column], cells: &'a [Value], name: &str) -> Option<&'a str> {
    columns
        .iter()
        .position(|column| column.name == name && column.priority == 0)
        .and_then(|index| cells.get(index))
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
}

fn best(found: impl Iterator<Item = Found>, text: &str, limit: usize) -> Vec<Found> {
    let text = text.to_lowercase();
    let mut found: Vec<_> = found
        .filter(|object| {
            object.name.to_lowercase().contains(&text)
                || object
                    .hosts
                    .as_ref()
                    .is_some_and(|hosts| hosts.to_lowercase().contains(&text))
        })
        .collect();
    found.sort_by_cached_key(|object| {
        (
            !object.name.to_lowercase().starts_with(&text),
            object.name.len(),
            object.name.clone(),
        )
    });
    found.truncate(limit);
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn pod(name: &str) -> Found {
        Found {
            group: String::new(),
            kind: "Pod".into(),
            namespace: "apps".into(),
            name: name.into(),
            health: None,
            hosts: None,
        }
    }

    #[test]
    fn keeps_the_names_with_the_text_prefix_matches_and_shorter_names_first() {
        let pods = ["my-web-1", "web-api", "WEB", "db", "web-api-canary"].map(pod);

        let names: Vec<_> = best(pods.into_iter(), "Web", 3)
            .into_iter()
            .map(|found| found.name)
            .collect();

        assert_eq!(names, ["WEB", "web-api", "web-api-canary"]);
    }

    fn table(columns: &[&str], rows: Value) -> Table {
        let columns: Vec<_> = columns
            .iter()
            .map(|name| json!({ "name": name, "type": "string", "priority": 0 }))
            .collect();
        serde_json::from_value(json!({ "columnDefinitions": columns, "rows": rows })).unwrap()
    }

    fn kind(group: &str, kind: &str) -> Kind {
        Kind {
            resource: kube::core::ApiResource {
                group: group.into(),
                version: "v1".into(),
                api_version: "v1".into(),
                kind: kind.into(),
                plural: format!("{}s", kind.to_lowercase()),
            },
            namespaced: true,
        }
    }

    fn row(name: &str, cells: Value) -> Value {
        json!({ "cells": cells, "object": { "metadata": { "namespace": "apps", "name": name } } })
    }

    #[test]
    fn gives_each_hit_the_health_the_lists_evaluate_and_a_short_status() {
        let pods = table(
            &["Name", "Ready", "Status", "Restarts", "Age"],
            json!([
                row("web", json!(["web", "0/1", "CrashLoopBackOff", 5, "1d"])),
                row("db", json!(["db", "1/1", "Running", 0, "1d"])),
                row("api", json!(["api", "0/1", "Running", 0, "1d"])),
            ]),
        );
        let deployments = table(
            &["Name", "Ready", "Up-to-date", "Available", "Age"],
            json!([row("web", json!(["web", "0/1", 1, 0, "1d"]))]),
        );
        let routes = table(
            &["Name", "Age", traefik::HOSTS],
            json!([row("web", json!(["web", "1d", "chat.home.arpa"]))]),
        );
        let health = |kind: &Kind, page: &Table| -> Vec<_> {
            rows(kind, page)
                .map(|found| found.health.map(|health| (health.status, health.text)))
                .collect()
        };

        assert_eq!(
            health(&kind("", "Pod"), &pods),
            [
                Some((Status::Failing, "CrashLoop".to_owned())),
                Some((Status::Ok, "Running".to_owned())),
                Some((Status::Pending, "Not ready".to_owned())),
            ]
        );
        assert_eq!(
            health(&kind("apps", "Deployment"), &deployments),
            [Some((Status::Failing, "0/1 ready".to_owned()))]
        );
        let route = rows(&kind("traefik.io", "IngressRoute"), &routes)
            .next()
            .unwrap();
        assert_eq!(
            (route.health, route.hosts.as_deref()),
            (None, Some("chat.home.arpa"))
        );
    }

    #[test]
    fn matches_an_ingress_route_on_its_host() {
        let route = Found {
            kind: "IngressRoute".into(),
            hosts: Some("chat.home.arpa".into()),
            ..pod("open-webui")
        };

        let names: Vec<_> = best([route, pod("chat-db"), pod("web")].into_iter(), "chat", 5)
            .into_iter()
            .map(|found| found.name)
            .collect();

        assert_eq!(names, ["chat-db", "open-webui"]);
    }
}
