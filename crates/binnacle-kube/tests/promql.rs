//! Tests of the PromQL source: detection and queries against the Prometheus and the VictoriaMetrics of
//! e2e/fixtures/promql.yaml on the k3d cluster (see tests/auth.rs for how `make it` runs them), and the credentials a
//! URL source sends, against a local listener.
use binnacle_kube::promql::{self, Auth, Source};
use binnacle_kube::{Kubeconfig, client};
use kube::Client;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

async fn admin() -> Client {
    let path = std::env::var("BINNACLE_IT_KUBECONFIG")
        .expect("BINNACLE_IT_KUBECONFIG names the k3d kubeconfig; run make it");
    let kubeconfig = Kubeconfig::read_from(path).unwrap();
    let context = kubeconfig.current_context.clone().unwrap();
    client(&kubeconfig, &context, &Default::default())
        .await
        .unwrap()
}

fn service(name: &str, port: u16) -> Source {
    Source::Service {
        namespace: "monitoring".into(),
        name: name.into(),
        port,
        path: String::new(),
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn detection_finds_the_metrics_api_prometheus_and_victoria_metrics() {
    let detection = promql::detect(&admin().await).await.unwrap();
    let api = detection.metrics_api.as_ref().unwrap();
    // Not whether it is available: metrics-server takes a while after the cluster starts.
    assert_eq!(api.service.as_deref(), Some("kube-system/metrics-server"));
    for (product, name, port) in [
        ("Prometheus", "prometheus", 9090),
        ("VictoriaMetrics", "victoria-metrics", 8428),
    ] {
        let found = detection
            .candidates
            .iter()
            .find(|candidate| candidate.source == service(name, port))
            .unwrap_or_else(|| panic!("{name} not found: {detection:?}"));
        assert_eq!(found.product, product);
        assert!(found.version.is_some(), "{found:?}");
    }
}

#[tokio::test]
#[ignore = "needs the k3d cluster; run make it"]
async fn both_backends_answer_a_query_through_the_service_proxy() {
    let client = admin().await;
    for source in [
        service("prometheus", 9090),
        service("victoria-metrics", 8428),
    ] {
        let answer = promql::query(&client, &source, None, "vector(1)")
            .await
            .unwrap();
        assert_eq!(answer.series, 1, "{source:?}");
        assert!(promql::query(&client, &source, None, "sum(").await.is_err());
    }
}

/// Answers one request with an empty vector and returns the request as received.
async fn one_request(listener: TcpListener) -> String {
    let (mut stream, _) = listener.accept().await.unwrap();
    let mut request = vec![0; 4096];
    let read = stream.read(&mut request).await.unwrap();
    let body = r#"{"status":"success","data":{"resultType":"vector","result":[]}}"#;
    let response = format!(
        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(response.as_bytes()).await.unwrap();
    String::from_utf8_lossy(&request[..read]).into_owned()
}

#[tokio::test]
async fn a_url_source_sends_its_credentials_under_its_path() {
    let unused =
        Client::try_from(kube::Config::new("http://127.0.0.1:1".parse().unwrap())).unwrap();
    for (auth, username, header) in [
        (Auth::Bearer, None, "authorization: Bearer s3cret"),
        (
            Auth::Basic,
            Some("me".to_owned()),
            "authorization: Basic bWU6czNjcmV0",
        ),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/prom/", listener.local_addr().unwrap());
        let received = tokio::spawn(one_request(listener));
        let source = Source::Url {
            url,
            auth,
            username,
        };
        let answer = promql::query(&unused, &source, Some("s3cret".into()), "up")
            .await
            .unwrap();
        assert_eq!(answer.series, 0);
        let request = received.await.unwrap().to_lowercase();
        assert!(
            request.starts_with("get /prom/api/v1/query?query=up "),
            "{request}"
        );
        assert!(request.contains(&header.to_lowercase()), "{request}");
    }
}
