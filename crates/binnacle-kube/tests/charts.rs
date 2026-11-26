//! Integration test of the chart repository browser against the k3d cluster: an Argo CD Application deploys from the
//! Helm chart repository e2e/fixtures/argo-cd.yaml serves, which the test reads through a port-forward, as the cluster
//! address does not resolve here; see tests/auth.rs for how it runs. It removes the Application, even on a panic.
use std::panic::AssertUnwindSafe;

use binnacle_kube::charts::{self, Added};
use binnacle_kube::forward::{Forward, Target, TargetKind};
use binnacle_kube::{Kubeconfig, argo, client};
use futures::FutureExt;
use kube::Client;
use kube::api::{Api, DeleteParams, DynamicObject, ListParams, PostParams};
use serde_json::json;

const ARGOCD: &str = "argocd";
const REPOSITORY: &str = "http://e2e-charts.argocd.svc.cluster.local";
const FAKES: &str = "binnacle.dev/it=charts";

async fn k3d() -> Client {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap()
}

fn applications(client: &Client) -> Api<DynamicObject> {
    Api::namespaced_with(client.clone(), ARGOCD, &argo::application())
}

async fn remove_fakes(client: &Client) {
    for app in applications(client)
        .list(&ListParams::default().labels(FAKES))
        .await
        .unwrap()
    {
        applications(client)
            .delete(&app.metadata.name.unwrap(), &DeleteParams::default())
            .await
            .unwrap();
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster with Argo CD; run make it"]
async fn lists_the_repository_an_application_uses_with_its_chart_and_versions() {
    let client = k3d().await;
    remove_fakes(&client).await;
    let app = serde_json::from_value::<DynamicObject>(json!({
        "apiVersion": "argoproj.io/v1alpha1", "kind": "Application",
        "metadata": { "name": "binnacle-it-charts", "labels": { "binnacle.dev/it": "charts" } },
        "spec": {
            "project": "default",
            "source": { "repoURL": REPOSITORY, "chart": "e2e-config", "targetRevision": "0.1.0" },
            "destination": { "server": "https://kubernetes.default.svc", "namespace": "binnacle-it-charts" },
        },
    }))
    .unwrap();
    applications(&client)
        .create(&PostParams::default(), &app)
        .await
        .unwrap();

    let run = AssertUnwindSafe(async {
        let added = [Added {
            name: "by hand".into(),
            url: "https://charts.example.com/".into(),
        }];
        let repositories = charts::repositories(&client, &added).await.unwrap();
        let used = repositories
            .iter()
            .find(|repository| repository.url == REPOSITORY)
            .expect("the repository of the Application");
        assert!(!used.added);
        assert!(
            used.users.iter().any(|user| user.kind == "Application"
                && user.namespace == ARGOCD
                && user.name == "binnacle-it-charts"
                && user.chart == "e2e-config"
                && user.version == "0.1.0"),
            "{:?}",
            used.users
        );
        let by_hand = repositories
            .iter()
            .find(|repository| repository.url == "https://charts.example.com")
            .expect("the repository added by hand");
        assert_eq!((by_hand.name.as_str(), by_hand.added), ("by hand", true));

        let target = Target {
            namespace: ARGOCD.into(),
            kind: TargetKind::Service,
            name: "e2e-charts".into(),
            port: 80,
        };
        let forward = Forward::start(&client, target, 0).await.unwrap();
        let url = format!("http://127.0.0.1:{}", forward.local_port);
        let listed = charts::charts(&url, None).await.unwrap();
        assert_eq!(
            listed
                .iter()
                .map(|chart| (chart.name.as_str(), chart.version.as_str(), chart.versions))
                .collect::<Vec<_>>(),
            [("e2e-config", "0.2.0", 2)]
        );
        let versions = charts::versions(&url, "e2e-config", None).await.unwrap();
        assert_eq!(
            versions
                .iter()
                .map(|version| (
                    version.version.as_str(),
                    version.app_version.as_str(),
                    version.created.as_str()
                ))
                .collect::<Vec<_>>(),
            [
                ("0.2.0", "1.0.2.0", "2026-11-20T10:00:00Z"),
                ("0.1.0", "1.0.1.0", "2026-11-10T10:00:00Z")
            ]
        );
        let files = charts::files(&url, "e2e-config", "0.1.0", None)
            .await
            .unwrap();
        assert!(
            files.readme.starts_with("# e2e-config 0.1.0"),
            "{}",
            files.readme
        );
        assert_eq!(files.values, "greeting: hello\n");
    })
    .catch_unwind()
    .await;

    remove_fakes(&client).await;
    if let Err(panic) = run {
        std::panic::resume_unwind(panic);
    }
}
