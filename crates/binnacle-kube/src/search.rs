//! Finds objects by name for the command palette.
use futures::future::try_join_all;
use kube::Client;
use kube::api::{Api, ListParams};
use kube::core::DynamicObject;

use crate::{ConnectError, Kind, access};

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

/// An object whose name matched, as the palette lists it.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Found {
    pub group: String,
    pub kind: String,
    /// Empty for a cluster-scoped object.
    pub namespace: String,
    pub name: String,
}

/// The objects of `kinds` whose name contains `text`, ignoring case: names that start with it first, then shorter
/// names, at most `limit`. `namespace` narrows the namespaced kinds; `None` searches every namespace. Kinds that RBAC
/// denies a list of, in `namespace` or else the context's, are skipped, and so are lists the server forbids: a Role in
/// one namespace passes that check but not a list in every namespace. Lists metadata only and opens no watch.
// shortcut: lists the metadata of every object of each kind on each search; read the watch rows instead when a view
// already watches the kind, or page the lists, if large clusters make the palette slow.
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
    let lists = try_join_all(kinds.iter().map(|kind| {
        let api: Api<DynamicObject> = match namespace {
            Some(namespace) if kind.namespaced => {
                Api::namespaced_with(client.clone(), namespace, &kind.resource)
            }
            _ => Api::all_with(client.clone(), &kind.resource),
        };
        async move {
            match api.list_metadata(&ListParams::default()).await {
                Err(kube::Error::Api(status)) if status.code == 403 => Ok(Vec::new()),
                list => list.map(|list| list.items),
            }
        }
    }))
    .await?;
    let found = kinds.iter().zip(lists).flat_map(|(kind, items)| {
        items.into_iter().map(|object| Found {
            group: kind.resource.group.clone(),
            kind: kind.resource.kind.clone(),
            namespace: object.metadata.namespace.unwrap_or_default(),
            name: object.metadata.name.unwrap_or_default(),
        })
    });
    Ok(best(found, text, limit))
}

fn best(found: impl Iterator<Item = Found>, text: &str, limit: usize) -> Vec<Found> {
    let text = text.to_lowercase();
    let mut found: Vec<_> = found
        .filter(|object| object.name.to_lowercase().contains(&text))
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

    fn pod(name: &str) -> Found {
        Found {
            group: String::new(),
            kind: "Pod".into(),
            namespace: "apps".into(),
            name: name.into(),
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
}
