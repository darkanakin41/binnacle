//! cert-manager: when a Certificate expires and renews, as list cells, and its manual renewal.
use kube::Client;
use kube::api::{Api, PostParams};
use kube::core::{ApiResource, DynamicObject};
use serde_json::{Value, json};

use crate::{ConnectError, Kind};

pub const GROUP: &str = "cert-manager.io";
/// The columns a Certificate list gets after the Certificate's own: `status.notAfter` and `status.renewalTime`, RFC 3339.
pub const EXPIRES: &str = "Expires";
pub const RENEWS: &str = "Renews";
/// The annotation cert-manager sets on the Secret a Certificate issues.
pub const CERTIFICATE_NAME: &str = "cert-manager.io/certificate-name";

pub fn is_certificate(resource: &ApiResource) -> bool {
    resource.group == GROUP && resource.kind == "Certificate"
}

/// A `cert-manager.io/v1` kind.
pub fn resource(kind: &str, plural: &str) -> ApiResource {
    ApiResource {
        group: GROUP.into(),
        version: "v1".into(),
        api_version: format!("{GROUP}/v1"),
        kind: kind.into(),
        plural: plural.into(),
    }
}

/// Adds the Expires and Renews cells to a Table of Certificates read with their object (`includeObject=Object`), as
/// the CRD prints neither. Each cell is the RFC 3339 time, null before the first issuance.
pub(crate) fn add_validity(table: &mut Value) {
    if let Some(columns) = table["columnDefinitions"].as_array_mut()
        && !columns.is_empty()
    {
        for name in [EXPIRES, RENEWS] {
            columns.push(
                json!({ "name": name, "type": "string", "format": "date-time", "priority": 0 }),
            );
        }
    }
    for row in table["rows"].as_array_mut().into_iter().flatten() {
        let status = &row["object"]["status"];
        let times = [status["notAfter"].clone(), status["renewalTime"].clone()];
        if let Some(cells) = row["cells"].as_array_mut() {
            cells.extend(times);
        }
    }
}

/// Has cert-manager issue the Certificate again now, as `cmctl renew` does: it sets the Issuing condition to True
/// through the status subresource (cert-manager/cmctl v2.1.1, pkg/renew/renew.go, `renewCertificate`). A replace,
/// so a status cert-manager changed since the read fails with a conflict rather than being overwritten.
pub async fn renew(
    client: &Client,
    kind: &Kind,
    namespace: &str,
    name: &str,
) -> Result<(), ConnectError> {
    let api: Api<DynamicObject> = Api::namespaced_with(client.clone(), namespace, &kind.resource);
    let mut certificate = api.get_status(name).await?;
    let issuing = json!({
        "type": "Issuing",
        "status": "True",
        "reason": "ManuallyTriggered",
        "message": "Certificate re-issuance manually triggered",
        "lastTransitionTime": jiff::Timestamp::now().to_string(),
        "observedGeneration": certificate.metadata.generation,
    });
    set_condition(&mut certificate.data["status"], issuing);
    api.replace_status(name, &PostParams::default(), &certificate)
        .await?;
    Ok(())
}

/// Replaces the condition of the same type, keeping its transition time when its status stays, or adds it; as
/// cert-manager's `apiutil.SetCertificateCondition` does.
fn set_condition(status: &mut Value, mut condition: Value) {
    if !status["conditions"].is_array() {
        status["conditions"] = json!([]);
    }
    let conditions = status["conditions"].as_array_mut().expect("set above");
    match conditions
        .iter_mut()
        .find(|existing| existing["type"] == condition["type"])
    {
        Some(existing) => {
            if existing["status"] == condition["status"] {
                condition["lastTransitionTime"] = existing["lastTransitionTime"].clone();
            }
            *existing = condition;
        }
        None => conditions.push(condition),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_the_expiry_and_renewal_cells_from_the_status() {
        let mut table = json!({
            "columnDefinitions": [{ "name": "Name", "type": "string" }],
            "rows": [
                { "cells": ["a"], "object": { "status": { "notAfter": "2027-01-21T09:14:00Z", "renewalTime": "2026-12-22T09:14:00Z" } } },
                { "cells": ["b"], "object": { "status": {} } }
            ]
        });
        add_validity(&mut table);
        let names: Vec<_> = table["columnDefinitions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|column| column["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["Name", EXPIRES, RENEWS]);
        assert_eq!(
            table["rows"][0]["cells"],
            json!(["a", "2027-01-21T09:14:00Z", "2026-12-22T09:14:00Z"])
        );
        assert_eq!(table["rows"][1]["cells"], json!(["b", null, null]));
    }

    #[test]
    fn leaves_the_null_columns_of_later_watch_events() {
        let mut table =
            json!({ "columnDefinitions": null, "rows": [{ "cells": ["a"], "object": {} }] });
        add_validity(&mut table);
        assert!(table["columnDefinitions"].is_null());
    }

    #[test]
    fn sets_issuing_like_cmctl_and_keeps_the_other_conditions() {
        let ready = json!({ "type": "Ready", "status": "True" });
        let mut status = json!({ "conditions": [ready] });
        let issuing =
            |at: &str| json!({ "type": "Issuing", "status": "True", "lastTransitionTime": at });
        set_condition(&mut status, issuing("t1"));
        assert_eq!(status["conditions"], json!([ready, issuing("t1")]));
        // Still True: the transition time stays.
        set_condition(&mut status, issuing("t2"));
        assert_eq!(status["conditions"], json!([ready, issuing("t1")]));

        let mut empty = Value::Null;
        set_condition(&mut empty, issuing("t1"));
        assert_eq!(empty["conditions"], json!([issuing("t1")]));
    }
}
