//! The write actions on one object. The app confirms each one before it calls them.
use kube::Client;
use kube::api::{Api, DeleteParams, PostParams};
use kube::core::{DynamicObject, Request, Resource};
use serde_json::Value;

use crate::{ConnectError, Kind};

/// Deletes the object `name` of `kind`, in `namespace` (empty for a cluster-scoped kind), with its default grace period.
pub async fn delete(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
) -> Result<(), ConnectError> {
    let api: Api<DynamicObject> = if kind.namespaced {
        Api::namespaced_with(client.clone(), namespace, &kind.resource)
    } else {
        Api::all_with(client.clone(), &kind.resource)
    };
    api.delete(name, &DeleteParams::default()).await?;
    Ok(())
}

/// Replaces the object `name` of `kind` with `object`, as `kubectl edit` does, and returns it as stored. The API server
/// refuses it with a conflict when its `metadata.resourceVersion` is no longer the live one, and names every unknown or
/// duplicate field. With `dry_run`, the server runs every check and stores nothing.
pub async fn replace(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
    object: &Value,
    dry_run: bool,
) -> Result<Value, ConnectError> {
    // Without it the API server replaces whatever is live, which would overwrite a change made since the read.
    if !object["metadata"]["resourceVersion"].is_string() {
        return Err(ConnectError::Failed {
            message:
                "metadata.resourceVersion is missing: the app replaces only the version it read"
                    .into(),
        });
    }
    let namespace = kind.namespaced.then_some(namespace);
    let params = PostParams {
        dry_run,
        field_manager: Some("binnacle".into()),
    };
    let (mut parts, body) = Request::new(DynamicObject::url_path(&kind.resource, namespace))
        .replace(name, &params, serde_json::to_vec(object)?)?
        .into_parts();
    // PostParams has no field validation; the query already holds fieldManager.
    parts.uri = format!("{}&fieldValidation=Strict", parts.uri).parse()?;
    match client
        .request::<Value>(http::Request::from_parts(parts, body))
        .await
    {
        Err(kube::Error::Api(status)) if status.code == 409 => Err(ConnectError::Conflict {
            message: status.message,
        }),
        stored => Ok(crate::detail::shown(stored?)),
    }
}
