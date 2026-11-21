//! The write actions on one object. The app confirms each one before it calls them.
use kube::Client;
use kube::api::{Api, DeleteParams};
use kube::core::DynamicObject;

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
