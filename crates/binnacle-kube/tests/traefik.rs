//! Integration test of the IngressRoute view against the k3d cluster, whose k3s ships Traefik and its CRDs; see
//! tests/auth.rs for how it runs. It acts only on objects in a namespace of its own.
use std::collections::HashMap;
use std::panic::AssertUnwindSafe;
use std::time::Duration;

use binnacle_kube::traefik::{self, HOSTS, Matched, PATHS, TLS};
use binnacle_kube::{Kind, Kubeconfig, Update, WatchManager, WatchSettings, client, detail};
use futures::FutureExt;
use k8s_openapi::api::core::v1::Namespace;
use kube::Client;
use kube::api::{Api, DeleteParams, ListParams, PostParams, ResourceExt};
use kube::core::{ApiResource, DynamicObject};
use serde_json::json;

/// Labels the namespaces of this test, so that any run removes what a failed one left.
const FAKES: &str = "binnacle.dev/it=traefik";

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

fn ingress_route() -> Kind {
    Kind {
        resource: ApiResource {
            group: traefik::GROUP.into(),
            version: "v1alpha1".into(),
            api_version: format!("{}/v1alpha1", traefik::GROUP),
            kind: "IngressRoute".into(),
            plural: "ingressroutes".into(),
        },
        namespaced: true,
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster with the Traefik CRDs; run make it"]
async fn reads_the_hosts_paths_and_backends_of_an_ingress_route() {
    let kubeconfig = kubeconfig();
    let context = kubeconfig.current_context.clone().unwrap();
    let client = client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap();
    remove_fakes(&client).await;
    let outcome = AssertUnwindSafe(detail_and_list(client.clone(), kubeconfig, context))
        .catch_unwind()
        .await;
    remove_fakes(&client).await;
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

async fn detail_and_list(client: Client, kubeconfig: Kubeconfig, context: String) {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let ns = format!("binnacle-it-traefik-{}", now.unwrap().as_millis());
    let namespace = serde_json::from_value(
        json!({ "metadata": { "name": ns, "labels": { "binnacle.dev/it": "traefik" } } }),
    )
    .unwrap();
    Api::<Namespace>::all(client.clone())
        .create(&PostParams::default(), &namespace)
        .await
        .unwrap();

    let kind = ingress_route();
    let route: DynamicObject = serde_json::from_value(json!({
        "apiVersion": "traefik.io/v1alpha1", "kind": "IngressRoute", "metadata": { "name": "web" },
        "spec": {
            "entryPoints": ["websecure"],
            "routes": [
                { "match": "Host(`web.binnacle.dev`) && PathPrefix(`/api`)", "kind": "Rule",
                  "middlewares": [{ "name": "strip" }], "services": [{ "name": "web", "port": 80 }] },
                { "match": "Host(`web.binnacle.dev`) && Header(`X-Debug`, `1`)", "kind": "Rule",
                  "services": [{ "name": "web", "port": 80 }] },
            ],
            "tls": { "secretName": "web-tls" },
        },
    }))
    .unwrap();
    Api::<DynamicObject>::namespaced_with(client.clone(), &ns, &kind.resource)
        .create(&PostParams::default(), &route)
        .await
        .unwrap();

    // The detail reads the first rule, and leaves the second one raw.
    let read = detail::read(&client, &kind, &ns, "web", &[]).await.unwrap();
    assert_eq!(
        read.routes,
        [
            Some(Matched {
                hosts: vec!["web.binnacle.dev".into()],
                paths: vec!["/api*".into()],
            }),
            None,
        ]
    );
    assert_eq!(
        read.object["spec"]["routes"][0]["services"][0]["name"],
        "web"
    );

    // The list gets the hosts, paths and TLS columns.
    let manager = WatchManager::new(kubeconfig, HashMap::new(), WatchSettings::default());
    let mut view = manager
        .subscribe(&context, &kind.resource, Some(&ns))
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
    assert_eq!(cells[at(HOSTS)], "web.binnacle.dev");
    assert_eq!(cells[at(PATHS)], "/api*");
    assert_eq!(cells[at(TLS)], "web-tls");
}
