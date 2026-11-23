//! Integration test of the Helm releases against the k3d cluster, through the helm binary of the dev image; see
//! tests/auth.rs for how it runs. It installs e2e/fixtures/chart as a release of its own in `default`.
use binnacle_kube::helm::Helm;
use binnacle_kube::{ConnectError, ConnectionOverride, Kubeconfig};

const RELEASE: &str = "binnacle-it-helm";
const NAMESPACE: &str = "default";
const CHART: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../e2e/fixtures/chart");

fn helm(binary: &str) -> Helm {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let context = Kubeconfig::read_from(&path)
        .unwrap()
        .current_context
        .unwrap();
    Helm {
        binary: binary.into(),
        kubeconfig: path.into(),
        context,
        overrides: ConnectionOverride::default(),
        impersonation: None,
    }
}

/// Runs helm directly, for what the app does not do: install and uninstall.
fn setup(args: &[&str]) -> bool {
    let helm = helm("helm");
    std::process::Command::new("helm")
        .args(args)
        .arg(format!("--kube-context={}", helm.context))
        .arg(format!("--namespace={NAMESPACE}"))
        .env("KUBECONFIG", &helm.kubeconfig)
        .status()
        .unwrap()
        .success()
}

fn message(error: ConnectError) -> String {
    match error {
        ConnectError::Failed { message } => message,
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster and helm; run make it"]
async fn lists_upgrades_and_rolls_back_a_release() {
    setup(&["uninstall", RELEASE, "--ignore-not-found", "--wait"]);
    assert!(setup(&["install", RELEASE, CHART, "--set", "message=one"]));
    let helm = helm("helm");

    let releases = helm.list().await.unwrap();
    let release = releases
        .iter()
        .find(|release| release.name == RELEASE)
        .unwrap();
    assert_eq!(
        (
            release.namespace.as_str(),
            release.revision.as_str(),
            release.status.as_str(),
            release.chart.as_str()
        ),
        (NAMESPACE, "1", "deployed", "binnacle-test-0.1.0")
    );
    assert_eq!(
        helm.values(NAMESPACE, RELEASE).await.unwrap(),
        "message: one\n"
    );

    helm.upgrade(NAMESPACE, RELEASE, CHART, "", "message: two\n")
        .await
        .unwrap();
    assert_eq!(
        helm.values(NAMESPACE, RELEASE).await.unwrap(),
        "message: two\n"
    );
    assert_eq!(helm.history(NAMESPACE, RELEASE).await.unwrap().len(), 2);

    helm.rollback(NAMESPACE, RELEASE, 1).await.unwrap();
    let history = helm.history(NAMESPACE, RELEASE).await.unwrap();
    let last = history.last().unwrap();
    assert_eq!(
        (history.len(), last.revision, last.status.as_str()),
        (3, 3, "deployed")
    );
    assert_eq!(last.description, "Rollback to 1");
    assert_eq!(
        helm.values(NAMESPACE, RELEASE).await.unwrap(),
        "message: one\n"
    );

    // A name that looks like a flag stays a name.
    assert!(
        message(helm.values(NAMESPACE, "--help").await.unwrap_err())
            .contains("Release name is invalid")
    );
    assert!(setup(&["uninstall", RELEASE, "--wait"]));
}
