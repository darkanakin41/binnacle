//! Secret values stay on the cluster until the user reveals or copies one. The views read a Secret with `list` and get
//! its values masked; only `value` reads one, with `get`.
use k8s_openapi::ByteString;
use k8s_openapi::api::core::v1::Secret;
use kube::Api;
use kube::Client;
use serde_json::Value;

use crate::{ConnectError, Kind};

/// What the views show in place of each value of a Secret. Not base64, so no real value of `data` can equal it.
pub const MASK: &str = "********";

pub fn is_secret(kind: &Kind) -> bool {
    kind.resource.group.is_empty() && kind.resource.kind == "Secret"
}

/// `kubectl apply` keeps the applied object here, values included, in plain text when it set `stringData`.
const LAST_APPLIED: &str = "kubectl.kubernetes.io/last-applied-configuration";
const LAST_APPLIED_POINTER: &str =
    "/metadata/annotations/kubectl.kubernetes.io~1last-applied-configuration";

/// The object with each value of `data`, and the last applied configuration, masked when `kind` is Secret; any other
/// object unchanged.
pub(crate) fn masked(kind: &Kind, mut object: Value) -> Value {
    if !is_secret(kind) {
        return object;
    }
    if let Some(data) = object.pointer_mut("/data").and_then(Value::as_object_mut) {
        data.values_mut().for_each(|value| *value = MASK.into());
    }
    if let Some(applied) = object.pointer_mut(LAST_APPLIED_POINTER) {
        *applied = MASK.into();
    }
    object
}

/// The value of `key` in the Secret `name`, read with `get`, as text; base64 when it is not UTF-8.
pub async fn value(
    client: &Client,
    namespace: &str,
    name: &str,
    key: &str,
) -> Result<String, ConnectError> {
    let mut data = live(client, namespace, name)
        .await?
        .data
        .unwrap_or_default();
    let ByteString(bytes) = data.remove(key).ok_or_else(|| ConnectError::Failed {
        message: format!("the Secret {name} has no key {key}"),
    })?;
    Ok(String::from_utf8(bytes).unwrap_or_else(|binary| {
        // ByteString serializes as base64.
        serde_json::to_value(ByteString(binary.into_bytes()))
            .ok()
            .and_then(|text| text.as_str().map(Into::into))
            .unwrap_or_default()
    }))
}

/// The edited Secret with each value still masked, and the last applied configuration, put back from the live Secret,
/// read with `get`, so an edit replaces only the values the user changed. A key the live Secret no longer has is left
/// masked, which the API server refuses.
pub(crate) async fn unmasked(
    client: &Client,
    namespace: &str,
    name: &str,
    mut object: Value,
) -> Result<Value, ConnectError> {
    let masked_data = object["data"]
        .as_object()
        .is_some_and(|data| data.values().any(|value| value == MASK));
    let masked_applied = object
        .pointer(LAST_APPLIED_POINTER)
        .is_some_and(|value| value == MASK);
    if !masked_data && !masked_applied {
        return Ok(object);
    }
    let live = live(client, namespace, name).await?;
    if let Some(data) = object.pointer_mut("/data").and_then(Value::as_object_mut) {
        let live = live.data.unwrap_or_default();
        for (key, value) in data.iter_mut().filter(|(_, value)| *value == MASK) {
            if let Some(bytes) = live.get(key) {
                *value = serde_json::to_value(bytes)?;
            }
        }
    }
    if masked_applied && let Some(annotations) = object["metadata"]["annotations"].as_object_mut() {
        match live
            .metadata
            .annotations
            .unwrap_or_default()
            .remove(LAST_APPLIED)
        {
            Some(applied) => annotations.insert(LAST_APPLIED.into(), applied.into()),
            None => annotations.remove(LAST_APPLIED),
        };
    }
    Ok(object)
}

async fn live(client: &Client, namespace: &str, name: &str) -> Result<Secret, ConnectError> {
    Ok(Api::<Secret>::namespaced(client.clone(), namespace)
        .get(name)
        .await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use kube::core::ApiResource;
    use serde_json::json;

    fn kind(group: &str, kind: &str) -> Kind {
        Kind {
            resource: ApiResource {
                group: group.into(),
                version: "v1".into(),
                api_version: "v1".into(),
                kind: kind.into(),
                plural: format!("{}s", kind.to_lowercase()),
            },
            namespaced: true,
        }
    }

    #[test]
    fn masks_every_value_of_a_secret_only() {
        let object = json!({ "metadata": { "name": "db" }, "type": "Opaque", "data": { "user": "YWRtaW4=", "password": "aHVudGVyMg==" } });
        assert_eq!(
            masked(&kind("", "Secret"), object.clone()),
            json!({ "metadata": { "name": "db" }, "type": "Opaque", "data": { "user": MASK, "password": MASK } })
        );
        assert_eq!(masked(&kind("", "ConfigMap"), object.clone()), object);
        assert_eq!(
            masked(&kind("example.com", "Secret"), object.clone()),
            object
        );
        let empty = json!({ "metadata": { "name": "empty" } });
        assert_eq!(masked(&kind("", "Secret"), empty.clone()), empty);
        let applied = json!({ "metadata": { "annotations": { LAST_APPLIED: "{\"stringData\":{\"password\":\"hunter2\"}}", "team": "db" } } });
        assert_eq!(
            masked(&kind("", "Secret"), applied),
            json!({ "metadata": { "annotations": { LAST_APPLIED: MASK, "team": "db" } } })
        );
    }
}
