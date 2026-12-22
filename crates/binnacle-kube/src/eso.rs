//! External Secrets Operator: where a Secret comes from.
use kube::Client;
use serde_json::Value;

const GROUP: &str = "external-secrets.io";

/// Whether `api_version` is one of the ESO API group, such as `external-secrets.io/v1`.
fn is_eso(api_version: &str) -> bool {
    api_version
        .split_once('/')
        .is_some_and(|(group, _)| group == GROUP)
}

/// The reference to the ExternalSecret that controls the object of `metadata`.
pub(crate) fn owner(metadata: &Value) -> Option<&Value> {
    let owners = metadata["ownerReferences"].as_array()?;
    owners.iter().find(|owner| {
        owner["kind"] == "ExternalSecret"
            && owner["controller"] == true
            && is_eso(owner["apiVersion"].as_str().unwrap_or_default())
    })
}

/// The ExternalSecret that controls a Secret, then the (Cluster)SecretStore it reads from, nearest first; the store
/// alone for an ExternalSecret. Empty for other objects. A link RBAC denies or that is missing ends the chain.
pub(crate) async fn upstream(client: &Client, object: &Value) -> Vec<Value> {
    let namespace = object["metadata"]["namespace"].as_str().unwrap_or_default();
    let mut chain = Vec::new();
    let external_secret = if object["apiVersion"] == "v1" && object["kind"] == "Secret" {
        let Some(owner) = owner(&object["metadata"]) else {
            return chain;
        };
        let path = format!(
            "/apis/{}/namespaces/{namespace}/externalsecrets/{}",
            owner["apiVersion"].as_str().unwrap_or_default(),
            owner["name"].as_str().unwrap_or_default()
        );
        let Some(read) = get(client, &path).await else {
            return chain;
        };
        chain.push(read);
        &chain[0]
    } else if object["kind"] == "ExternalSecret"
        && is_eso(object["apiVersion"].as_str().unwrap_or_default())
    {
        object
    } else {
        return chain;
    };
    if let Some(path) = store_path(external_secret)
        && let Some(store) = get(client, &path).await
    {
        chain.push(store);
    }
    chain
}

/// The API path of the store an ExternalSecret reads from; a SecretStore when its ref names no kind, as ESO defaults.
// shortcut: the store of spec.secretStoreRef only; a `sourceRef` per data entry can name others.
fn store_path(external_secret: &Value) -> Option<String> {
    let api_version = external_secret["apiVersion"].as_str()?;
    let namespace = external_secret["metadata"]["namespace"].as_str()?;
    let store = &external_secret["spec"]["secretStoreRef"];
    let name = store["name"].as_str()?;
    Some(match store["kind"].as_str() {
        Some("ClusterSecretStore") => format!("/apis/{api_version}/clustersecretstores/{name}"),
        _ => format!("/apis/{api_version}/namespaces/{namespace}/secretstores/{name}"),
    })
}

/// Whether the ExternalSecret `object` reads from the store `kind`/`name`.
pub(crate) fn reads_from(object: &Value, kind: &str, name: &str) -> bool {
    let store = &object["spec"]["secretStoreRef"];
    store["name"] == name && store["kind"].as_str().unwrap_or("SecretStore") == kind
}

async fn get(client: &Client, path: &str) -> Option<Value> {
    let request = http::Request::get(path).body(Vec::new()).ok()?;
    let object = client.request::<Value>(request).await.ok()?;
    Some(crate::detail::shown(object))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn finds_the_store_of_an_external_secret() {
        let external_secret = |store: Value| {
            json!({
                "apiVersion": "external-secrets.io/v1", "kind": "ExternalSecret",
                "metadata": { "name": "db", "namespace": "apps" },
                "spec": { "secretStoreRef": store },
            })
        };
        let cluster = external_secret(json!({ "kind": "ClusterSecretStore", "name": "vault" }));
        assert_eq!(
            store_path(&cluster).as_deref(),
            Some("/apis/external-secrets.io/v1/clustersecretstores/vault")
        );
        assert!(reads_from(&cluster, "ClusterSecretStore", "vault"));
        assert!(!reads_from(&cluster, "SecretStore", "vault"));

        let default = external_secret(json!({ "name": "local" }));
        assert_eq!(
            store_path(&default).as_deref(),
            Some("/apis/external-secrets.io/v1/namespaces/apps/secretstores/local")
        );
        assert!(reads_from(&default, "SecretStore", "local"));
        assert_eq!(store_path(&external_secret(Value::Null)), None);
    }
}
