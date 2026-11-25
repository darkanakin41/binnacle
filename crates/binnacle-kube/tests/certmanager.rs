//! Integration test of the cert-manager chain against the k3d cluster, which `make it` installs cert-manager on; see
//! tests/auth.rs for how it runs. It acts only on a self-signed issuer and certificate in a namespace of its own.
use std::collections::HashMap;
use std::panic::AssertUnwindSafe;
use std::time::Duration;

use binnacle_kube::certmanager::{self, EXPIRES, RENEWS};
use binnacle_kube::{Kind, Kubeconfig, Update, WatchManager, WatchSettings, client, detail};
use futures::FutureExt;
use k8s_openapi::api::core::v1::{Namespace, ServiceAccount};
use kube::Client;
use kube::api::{Api, DeleteParams, ListParams, PostParams, ResourceExt};
use kube::core::DynamicObject;
use serde_json::{Value, json};

/// Labels the namespaces of this test, so that any run removes what a failed one left.
const FAKES: &str = "binnacle.dev/it=certmanager";

fn kubeconfig() -> Kubeconfig {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    Kubeconfig::read_from(path).unwrap()
}

async fn remove_fakes(client: &Client) {
    let namespaces = Api::<Namespace>::all(client.clone());
    for namespace in namespaces
        .list(&ListParams::default().labels(FAKES))
        .await
        .unwrap()
    {
        if namespace.metadata.deletion_timestamp.is_none() {
            namespaces
                .delete(&namespace.name_any(), &DeleteParams::default())
                .await
                .unwrap();
        }
    }
}

/// Polls `check` every 500 ms for 60 s.
async fn eventually<F: AsyncFnMut() -> bool>(what: &str, mut check: F) {
    for _ in 0..120 {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    panic!("{what} within 60 s");
}

fn kind(name: &str, plural: &str) -> Kind {
    Kind {
        resource: certmanager::resource(name, plural),
        namespaced: name != "ClusterIssuer",
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster with cert-manager; run make it"]
async fn follows_the_chain_shows_the_expiry_and_renews_a_certificate() {
    let kubeconfig = kubeconfig();
    let context = kubeconfig.current_context.clone().unwrap();
    let client = client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap();
    remove_fakes(&client).await;
    let outcome = AssertUnwindSafe(chain_then_renew(client.clone(), kubeconfig, context))
        .catch_unwind()
        .await;
    remove_fakes(&client).await;
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

async fn chain_then_renew(client: Client, kubeconfig: Kubeconfig, context: String) {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let ns = format!("binnacle-it-certmanager-{}", now.unwrap().as_millis());
    let namespace = serde_json::from_value(
        json!({ "metadata": { "name": ns, "labels": { "binnacle.dev/it": "certmanager" } } }),
    )
    .unwrap();
    Api::<Namespace>::all(client.clone())
        .create(&PostParams::default(), &namespace)
        .await
        .unwrap();
    let accounts = Api::<ServiceAccount>::namespaced(client.clone(), &ns);
    eventually("the default ServiceAccount exists", async || {
        accounts.get_opt("default").await.unwrap().is_some()
    })
    .await;

    let (issuer, certificate) = (
        kind("Issuer", "issuers"),
        kind("Certificate", "certificates"),
    );
    let create = async |kind: &Kind, object: Value| {
        let object: DynamicObject = serde_json::from_value(object).unwrap();
        Api::<DynamicObject>::namespaced_with(client.clone(), &ns, &kind.resource)
            .create(&PostParams::default(), &object)
            .await
            .unwrap();
    };
    create(
        &issuer,
        json!({ "apiVersion": "cert-manager.io/v1", "kind": "Issuer", "metadata": { "name": "self" },
            "spec": { "selfSigned": {} } }),
    )
    .await;
    create(
        &certificate,
        json!({ "apiVersion": "cert-manager.io/v1", "kind": "Certificate", "metadata": { "name": "web" },
            "spec": { "secretName": "web-tls", "dnsNames": ["web.binnacle.dev"], "issuerRef": { "name": "self" } } }),
    )
    .await;
    let certificates =
        Api::<DynamicObject>::namespaced_with(client.clone(), &ns, &certificate.resource);
    let status = async || certificates.get("web").await.unwrap().data["status"].clone();
    // The Certificate turns Ready before cert-manager ends the issuance by setting the revision and removing the
    // Issuing condition; a renewal in between is lost. cert-manager may also issue it again on its own right after the
    // first issuance, and keeps only the request of the last revision, so the revision is read rather than assumed.
    let (mut issued, mut revision, mut read) = (Value::Null, 0, None);
    eventually(
        "the certificate is issued, with the request of its revision",
        async || {
            issued = status().await;
            let conditions = issued["conditions"].as_array().cloned().unwrap_or_default();
            let has = |kind: &str| {
                conditions
                    .iter()
                    .any(|condition| condition["type"] == kind && condition["status"] == "True")
            };
            let Some(current) = issued["revision"]
                .as_u64()
                .filter(|_| has("Ready") && !has("Issuing"))
            else {
                return false;
            };
            revision = current;
            // Certificate -> Secret and issuer, and its current request.
            let detail = detail::read(&client, &certificate, &ns, "web", &[])
                .await
                .unwrap();
            let requests: Vec<_> = detail
                .children
                .iter()
                .flatten()
                .map(|child| child.name.clone())
                .collect();
            read = Some(detail);
            requests == [format!("web-{revision}")]
        },
    )
    .await;
    let read = read.unwrap();
    assert!(!read.health.problem, "{:?}", read.health);
    assert_eq!(read.object["spec"]["secretName"], "web-tls");

    // Secret -> Certificate, whose status holds the expiry; the Secret's values stay masked.
    let secret = Kind {
        resource: kube::core::ApiResource::erase::<k8s_openapi::api::core::v1::Secret>(&()),
        namespaced: true,
    };
    let read = detail::read(&client, &secret, &ns, "web-tls", &[])
        .await
        .unwrap();
    let issuing = read.certificate.expect("the Secret names its Certificate");
    assert_eq!(issuing["metadata"]["name"], "web");
    assert_eq!(issuing["status"]["notAfter"], issued["notAfter"]);
    assert_eq!(read.object["data"]["tls.key"], binnacle_kube::secrets::MASK);

    // Issuer -> its Certificates.
    let read = detail::read(&client, &issuer, &ns, "self", &[])
        .await
        .unwrap();
    let issues: Vec<_> = read
        .children
        .unwrap()
        .into_iter()
        .map(|child| child.name)
        .collect();
    assert_eq!(issues, ["web"]);

    // The list gets the expiry and renewal columns, from the status.
    let manager = WatchManager::new(kubeconfig, HashMap::new(), WatchSettings::default());
    let mut view = manager
        .subscribe(&context, &certificate.resource, Some(&ns))
        .await
        .unwrap();
    let page = loop {
        match tokio::time::timeout(Duration::from_secs(30), view.updates.recv()).await {
            Ok(Some(Update::Page(page))) => break page,
            Ok(Some(_)) => {}
            other => panic!("expected a page, got {other:?}"),
        }
    };
    let columns: Vec<_> = page["columnDefinitions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|column| column["name"].as_str().unwrap())
        .collect();
    let at = |name: &str| columns.iter().position(|column| *column == name).unwrap();
    let cells = &page["rows"][0]["cells"];
    assert_eq!(cells[at(EXPIRES)], issued["notAfter"]);
    assert_eq!(cells[at(RENEWS)], issued["renewalTime"]);

    // Renew, as cmctl renew does: cert-manager issues a new request and revision.
    certmanager::renew(&client, &certificate, &ns, "web")
        .await
        .unwrap();
    let requests = Api::<DynamicObject>::namespaced_with(
        client.clone(),
        &ns,
        &certmanager::resource("CertificateRequest", "certificaterequests"),
    );
    let renewed = revision + 1;
    eventually("the request of the next revision", async || {
        requests
            .get_opt(&format!("web-{renewed}"))
            .await
            .unwrap()
            .is_some()
    })
    .await;
    eventually("the next revision issued", async || {
        status().await["revision"] == renewed
    })
    .await;
}
