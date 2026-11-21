//! The full object and its events, read when its detail opens.
use kube::Client;
use kube::api::{Api, ListParams};
use kube::core::{ApiResource, DynamicObject};
use serde_json::Value;

use crate::{ConnectError, Kind};

#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Detail {
    /// Without `metadata.managedFields`, which no view shows.
    pub object: Value,
    /// Newest first; None when RBAC denies the user a list of the events.
    pub events: Option<Vec<ObjectEvent>>,
}

#[derive(Debug, PartialEq, serde::Serialize)]
pub struct ObjectEvent {
    /// Normal or Warning.
    #[serde(rename = "type")]
    pub kind: String,
    pub reason: String,
    pub message: String,
    pub count: u64,
    /// When it last happened, RFC 3339.
    pub last: String,
}

/// The object `name` of `kind`, in `namespace` (empty for a cluster-scoped kind), and the events that involve it.
// shortcut: read once when the detail opens; watch the object when the detail must follow its changes.
pub async fn read(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
) -> Result<Detail, ConnectError> {
    let api: Api<DynamicObject> = if kind.namespaced {
        Api::namespaced_with(client.clone(), namespace, &kind.resource)
    } else {
        Api::all_with(client.clone(), &kind.resource)
    };
    let mut object = serde_json::to_value(api.get(name).await?)?;
    if let Some(metadata) = object["metadata"].as_object_mut() {
        metadata.remove("managedFields");
    }
    let uid = object["metadata"]["uid"].as_str().unwrap_or_default();
    let events = ApiResource {
        group: String::new(),
        version: "v1".into(),
        api_version: "v1".into(),
        kind: "Event".into(),
        plural: "events".into(),
    };
    // The events of a cluster-scoped object land in the default namespace, so those are listed in every namespace.
    let events: Api<DynamicObject> = if namespace.is_empty() {
        Api::all_with(client.clone(), &events)
    } else {
        Api::namespaced_with(client.clone(), namespace, &events)
    };
    let events = match events
        .list(&ListParams::default().fields(&format!("involvedObject.uid={uid}")))
        .await
    {
        Err(kube::Error::Api(status)) if status.code == 403 => None,
        list => Some(summary(list?.items)),
    };
    Ok(Detail { object, events })
}

fn summary(events: Vec<DynamicObject>) -> Vec<ObjectEvent> {
    let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
    let mut events: Vec<_> = events
        .into_iter()
        .map(|event| {
            let data = &event.data;
            // Events from the newer API carry their repeats in `series`.
            let series = &data["series"];
            let last = [
                &series["lastObservedTime"],
                &data["lastTimestamp"],
                &data["eventTime"],
                &data["firstTimestamp"],
            ]
            .into_iter()
            .find_map(Value::as_str);
            ObjectEvent {
                kind: text(&data["type"]),
                reason: text(&data["reason"]),
                message: text(&data["message"]),
                count: series["count"]
                    .as_u64()
                    .or(data["count"].as_u64())
                    .unwrap_or(1),
                last: last.unwrap_or_default().to_owned(),
            }
        })
        .collect();
    // RFC 3339 times in UTC sort as text.
    events.sort_by(|a, b| b.last.cmp(&a.last));
    events
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sums_up_the_events_newest_first() {
        let event = |value: Value| serde_json::from_value::<DynamicObject>(value).unwrap();
        let events = vec![
            event(json!({
                "apiVersion": "v1", "kind": "Event", "metadata": { "name": "a" },
                "type": "Normal", "reason": "Pulled", "message": "Image present",
                "lastTimestamp": "2026-11-20T10:00:00Z", "count": 3,
            })),
            event(json!({
                "apiVersion": "v1", "kind": "Event", "metadata": { "name": "b" },
                "type": "Warning", "reason": "BackOff", "message": "Back-off restarting",
                "eventTime": "2026-11-20T11:00:00.000000Z",
            })),
        ];

        assert_eq!(
            summary(events),
            [
                ObjectEvent {
                    kind: "Warning".into(),
                    reason: "BackOff".into(),
                    message: "Back-off restarting".into(),
                    count: 1,
                    last: "2026-11-20T11:00:00.000000Z".into(),
                },
                ObjectEvent {
                    kind: "Normal".into(),
                    reason: "Pulled".into(),
                    message: "Image present".into(),
                    count: 3,
                    last: "2026-11-20T10:00:00Z".into(),
                },
            ]
        );
    }
}
