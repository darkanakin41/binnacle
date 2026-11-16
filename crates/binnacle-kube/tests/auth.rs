//! Integration tests against the k3d cluster: `make it` writes its kubeconfig and sets BINNACLE_IT_KUBECONFIG.
//! They never fall back to KUBECONFIG or ~/.kube/config, so they cannot reach another cluster.
use std::collections::HashMap;

use base64::Engine;
use binnacle_kube::{ConnectError, ConnectionOverride, Kubeconfig, client};
use k8s_openapi::api::authentication::v1::{SelfSubjectReview, TokenRequest};
use k8s_openapi::api::core::v1::ServiceAccount;
use kube::api::{Api, PostParams};
use kube::config::{AuthInfo, ExecConfig};

const SERVICE_ACCOUNT: &str = "binnacle-it";
const SERVICE_ACCOUNT_USER: &str = "system:serviceaccount:default:binnacle-it";

/// The k3d kubeconfig, with the client-certificate user k3d creates, and its only context.
fn k3d() -> (Kubeconfig, String) {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    (kubeconfig, context)
}

/// The kubeconfig with `user` as the user of the context.
fn with_user(mut kubeconfig: Kubeconfig, context: &str, user: AuthInfo) -> Kubeconfig {
    let name = kubeconfig
        .contexts
        .iter()
        .find(|named| named.name == context)
        .unwrap()
        .context
        .as_ref()
        .unwrap()
        .user
        .clone()
        .unwrap();
    kubeconfig
        .auth_infos
        .iter_mut()
        .find(|named| named.name == name)
        .unwrap()
        .auth_info = Some(user);
    kubeconfig
}

/// The user the API server authenticated the client as.
async fn username(client: kube::Client) -> String {
    let review = Api::<SelfSubjectReview>::all(client)
        .create(&PostParams::default(), &Default::default())
        .await
        .unwrap();
    review.status.unwrap().user_info.unwrap().username.unwrap()
}

/// A token of the test ServiceAccount, which the client-certificate user creates if needed.
async fn service_account_token() -> String {
    let (kubeconfig, context) = k3d();
    let accounts = Api::<ServiceAccount>::namespaced(
        client(&kubeconfig, &context, &Default::default())
            .await
            .unwrap(),
        "default",
    );
    let mut account = ServiceAccount::default();
    account.metadata.name = Some(SERVICE_ACCOUNT.into());
    if let Err(error) = accounts.create(&PostParams::default(), &account).await {
        assert!(
            matches!(&error, kube::Error::Api(status) if status.code == 409),
            "{error}"
        );
    }
    let request = accounts
        .create_token_request(
            SERVICE_ACCOUNT,
            &PostParams::default(),
            &TokenRequest::default(),
        )
        .await
        .unwrap();
    request.status.unwrap().token
}

/// An exec plugin user that runs `script` with `sh -c` and these environment variables.
fn exec_user(script: &str, env: &[(&str, &str)]) -> AuthInfo {
    AuthInfo {
        exec: Some(ExecConfig {
            api_version: Some("client.authentication.k8s.io/v1".into()),
            command: Some("sh".into()),
            args: Some(vec!["-c".into(), script.into()]),
            env: Some(
                env.iter()
                    .map(|(name, value)| {
                        HashMap::from([
                            ("name".into(), name.to_string()),
                            ("value".into(), value.to_string()),
                        ])
                    })
                    .collect(),
            ),
            ..Default::default()
        }),
        ..Default::default()
    }
}

const PRINT_CREDENTIAL: &str = r#"printf '{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","status":{"token":"%s"}}' "$TOKEN""#;

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn client_certificate_user_authenticates() {
    let (kubeconfig, context) = k3d();
    let client = client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap();
    assert_eq!(username(client).await, "system:admin");
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn token_user_authenticates() {
    let (kubeconfig, context) = k3d();
    let user = AuthInfo {
        token: Some(service_account_token().await.into()),
        ..Default::default()
    };
    let client = client(
        &with_user(kubeconfig, &context, user),
        &context,
        &Default::default(),
    )
    .await
    .unwrap();
    assert_eq!(username(client).await, SERVICE_ACCOUNT_USER);
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn exec_plugin_user_authenticates() {
    let (kubeconfig, context) = k3d();
    let user = exec_user(
        PRINT_CREDENTIAL,
        &[("TOKEN", &service_account_token().await)],
    );
    let client = client(
        &with_user(kubeconfig, &context, user),
        &context,
        &Default::default(),
    )
    .await
    .unwrap();
    assert_eq!(username(client).await, SERVICE_ACCOUNT_USER);
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn expired_exec_plugin_login_reports_the_plugin_error_until_the_user_logs_in_again() {
    let (kubeconfig, context) = k3d();
    let login = std::env::temp_dir().join(format!("binnacle-it-login-{}", std::process::id()));
    let script = format!(
        r#"test -f "$LOGIN" || {{ echo "login expired, run: binnacle-login" >&2; exit 1; }}; {PRINT_CREDENTIAL}"#
    );
    let token = service_account_token().await;
    let user = exec_user(
        &script,
        &[("TOKEN", &token), ("LOGIN", login.to_str().unwrap())],
    );
    let kubeconfig = with_user(kubeconfig, &context, user);

    let expired = client(&kubeconfig, &context, &Default::default()).await;
    assert_eq!(
        expired.err(),
        Some(ConnectError::Login {
            message: "login expired, run: binnacle-login".into()
        })
    );

    std::fs::write(&login, "").unwrap();
    let connected = client(&kubeconfig, &context, &Default::default()).await;
    std::fs::remove_file(&login).unwrap();
    assert_eq!(username(connected.unwrap()).await, SERVICE_ACCOUNT_USER);
}

/// A server address outside the certificate's names, with no CA in the kubeconfig, connects only through the
/// overrides.
#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn overrides_supply_the_ca_and_tls_server_name() {
    let (mut kubeconfig, context) = k3d();
    let cluster = kubeconfig.clusters[0].cluster.as_mut().unwrap();
    let ca = base64::engine::general_purpose::STANDARD
        .decode(cluster.certificate_authority_data.take().unwrap())
        .unwrap();
    // Linux routes all of 127.0.0.0/8 to loopback, but the API server certificate names 127.0.0.1 only.
    cluster.server = Some(
        cluster
            .server
            .take()
            .unwrap()
            .replace("127.0.0.1", "127.0.0.2"),
    );
    let ca_file = std::env::temp_dir().join(format!("binnacle-it-ca-{}.pem", std::process::id()));
    std::fs::write(&ca_file, ca).unwrap();

    let error = client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap()
        .apiserver_version()
        .await
        .unwrap_err();
    assert!(matches!(
        ConnectError::from(error),
        ConnectError::Failed { .. }
    ));

    let overrides = ConnectionOverride {
        certificate_authority: Some(ca_file.to_str().unwrap().into()),
        tls_server_name: Some("kubernetes".into()),
        ..Default::default()
    };
    let connected = client(&kubeconfig, &context, &overrides).await;
    std::fs::remove_file(&ca_file).unwrap();
    assert_eq!(username(connected.unwrap()).await, "system:admin");
}

/// The plugin logs in once with a credential that has already expired, so the first request runs it again, and that
/// run fails like a login that expired during the session.
#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn exec_plugin_login_that_expires_during_the_session_reports_the_plugin_error() {
    let (kubeconfig, context) = k3d();
    let ran = std::env::temp_dir().join(format!("binnacle-it-ran-{}", std::process::id()));
    let script = r#"test -f "$RAN" && { echo "session expired, run: binnacle-login" >&2; exit 1; }; touch "$RAN"; printf '{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","status":{"token":"%s","expirationTimestamp":"2000-01-01T00:00:00Z"}}' "$TOKEN""#;
    let token = service_account_token().await;
    let user = exec_user(script, &[("TOKEN", &token), ("RAN", ran.to_str().unwrap())]);
    let client = client(
        &with_user(kubeconfig, &context, user),
        &context,
        &Default::default(),
    )
    .await;

    let error = client.unwrap().apiserver_version().await.unwrap_err();
    std::fs::remove_file(&ran).ok();
    assert_eq!(
        ConnectError::from(error),
        ConnectError::Login {
            message: "session expired, run: binnacle-login".into()
        }
    );
}
