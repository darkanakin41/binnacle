//! Helm chart repositories: the ones the cluster's objects deploy from (Argo CD Applications, Flux HelmRepositories and
//! HelmReleases), merged with the ones the user added, and what they hold. The app reads them over HTTP itself, an
//! `index.yaml` or the OCI registry API and the chart archive, so the host `helm repo` list is never used and no
//! credential ever goes to the helm binary. All answers are untrusted: each is bounded in size and only parsed.
use std::collections::BTreeMap;
use std::io::Read;
use std::time::Duration;

use base64::Engine;
use http::{HeaderMap, StatusCode, header};
use http_body_util::BodyExt;
use kube::api::{Api, ApiResource, DynamicObject, ListParams};
use kube::{Client, Config};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

use crate::ConnectError;

const TIMEOUT: Duration = Duration::from_secs(60);
const REDIRECTS: usize = 5;
const INDEX_LIMIT: usize = 32 << 20;
const ARCHIVE_LIMIT: usize = 16 << 20;
/// The whole archive once decompressed, so a small archive cannot expand without end.
const UNPACKED_LIMIT: u64 = 64 << 20;
const FILE_LIMIT: u64 = 1 << 20;
const JSON_LIMIT: usize = 4 << 20;
const TAG_PAGES: usize = 10;
const HELM_LAYER: &str = "application/vnd.cncf.helm.chart.content.v1.tar+gzip";

/// A repository the user added by hand, as `helmrepositories.json` keeps it, for all clusters.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct Added {
    pub name: String,
    pub url: String,
}

/// A repository and the cluster objects that use it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Repository {
    pub name: String,
    /// Without a trailing slash; `oci://` for a registry.
    pub url: String,
    /// Added by hand, so the user may remove it.
    pub added: bool,
    pub users: Vec<User>,
}

/// An object that deploys from a repository: an Argo CD Application, a Flux HelmRepository or HelmRelease.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct User {
    pub kind: String,
    pub namespace: String,
    pub name: String,
    /// Empty for a HelmRepository, which names no chart.
    pub chart: String,
    /// The version or range the object asks for; empty for the latest.
    pub version: String,
}

/// The username and the password or token of a repository, which the app keeps in the OS keychain.
#[derive(Clone, Deserialize, Serialize)]
pub struct Credentials {
    pub username: String,
    pub password: String,
}

impl std::fmt::Debug for Credentials {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Credentials({}, ***)", self.username)
    }
}

/// A chart of an HTTP repository, with its newest version.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chart {
    pub name: String,
    pub version: String,
    pub app_version: String,
    pub description: String,
    pub versions: usize,
}

/// A version of a chart; an OCI tag knows no date or app version.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub version: String,
    #[serde(default)]
    pub app_version: String,
    #[serde(default)]
    pub created: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing)]
    pub urls: Vec<String>,
}

/// What `helm show readme` and `helm show values` print for a version: the README and the default values, as text.
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub struct Files {
    pub readme: String,
    pub values: String,
}

#[derive(Deserialize)]
struct Index {
    #[serde(default)]
    entries: BTreeMap<String, Vec<Version>>,
}

/// A repository URL as the app compares them: trimmed, without a trailing slash, and `oci://` where Argo CD names a
/// registry without a scheme.
pub fn normalize(url: &str) -> String {
    let url = url.trim().trim_end_matches('/');
    if url.contains("://") {
        url.to_owned()
    } else {
        format!("oci://{url}")
    }
}

/// Checks a URL the user adds: HTTP, HTTPS or OCI, with a host and no user name or password in it.
pub fn check_url(url: &str) -> Result<String, ConnectError> {
    let url = url.trim().trim_end_matches('/');
    let parsed = Url::parse(url).map_err(|_| failed("The repository URL is not a URL."))?;
    if !matches!(parsed.scheme(), "http" | "https" | "oci") {
        return Err(failed(
            "The repository URL must start with https://, http:// or oci://.",
        ));
    }
    if parsed.host_str().is_none_or(str::is_empty) {
        return Err(failed("The repository URL names no host."));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(failed(
            "The repository URL must not hold a user name or password: set them as credentials.",
        ));
    }
    Ok(url.to_owned())
}

pub fn application() -> ApiResource {
    crate::argo::application()
}

fn flux(group: &str, version: &str, kind: &str, plural: &str) -> ApiResource {
    ApiResource {
        group: group.into(),
        version: version.into(),
        api_version: format!("{group}/{version}"),
        kind: kind.into(),
        plural: plural.into(),
    }
}

/// The repositories the cluster's objects use, merged with `added`. A missing CRD, or objects the user may not list,
/// give no repositories rather than an error, so the view still shows the rest.
pub async fn repositories(
    client: &Client,
    added: &[Added],
) -> Result<Vec<Repository>, ConnectError> {
    let source = "source.toolkit.fluxcd.io";
    let (applications, helm_repositories, helm_releases) = futures::try_join!(
        all(client, application()),
        all(
            client,
            flux(source, "v1", "HelmRepository", "helmrepositories")
        ),
        all(
            client,
            flux(
                "helm.toolkit.fluxcd.io",
                "v2",
                "HelmRelease",
                "helmreleases"
            )
        ),
    )?;
    Ok(merge(
        &applications,
        &helm_repositories,
        &helm_releases,
        added,
    ))
}

async fn all(client: &Client, resource: ApiResource) -> Result<Vec<Value>, ConnectError> {
    match Api::<DynamicObject>::all_with(client.clone(), &resource)
        .list(&ListParams::default())
        .await
    {
        Ok(list) => Ok(list
            .items
            .iter()
            .filter_map(|object| serde_json::to_value(object).ok())
            .collect()),
        Err(kube::Error::Api(status)) if status.code == 404 || status.code == 403 => Ok(vec![]),
        Err(error) => Err(error.into()),
    }
}

/// The repositories of the Argo CD Applications with a Helm source, of the Flux HelmRepositories and the HelmReleases
/// that use them, and the `added` ones, one per URL.
pub fn merge(
    applications: &[Value],
    helm_repositories: &[Value],
    helm_releases: &[Value],
    added: &[Added],
) -> Vec<Repository> {
    let mut repositories: BTreeMap<String, Repository> = BTreeMap::new();
    let mut use_ = |url: &str, name: Option<&str>, user: Option<User>, by_hand: bool| {
        let url = normalize(url);
        let repository = repositories
            .entry(url.clone())
            .or_insert_with(|| Repository {
                name: url.split_once("://").map_or(&*url, |(_, rest)| rest).into(),
                url,
                added: false,
                users: vec![],
            });
        if let Some(name) = name {
            repository.name = name.into();
        }
        repository.added |= by_hand;
        repository.users.extend(user);
    };
    let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
    let meta = |object: &Value| {
        (
            text(&object["metadata"]["namespace"]),
            text(&object["metadata"]["name"]),
        )
    };

    for app in applications {
        let (namespace, name) = meta(app);
        let spec = &app["spec"];
        let sources = std::iter::once(&spec["source"])
            .chain(spec["sources"].as_array().into_iter().flatten());
        for source in sources {
            let (Some(url), Some(chart)) = (
                source["repoURL"].as_str().filter(|url| !url.is_empty()),
                source["chart"].as_str().filter(|chart| !chart.is_empty()),
            ) else {
                continue;
            };
            let user = User {
                kind: "Application".into(),
                namespace: namespace.clone(),
                name: name.clone(),
                chart: chart.into(),
                version: text(&source["targetRevision"]),
            };
            use_(url, None, Some(user), false);
        }
    }

    let mut flux_urls = BTreeMap::new();
    for repository in helm_repositories {
        let Some(url) = repository["spec"]["url"]
            .as_str()
            .filter(|url| !url.is_empty())
        else {
            continue;
        };
        let (namespace, name) = meta(repository);
        flux_urls.insert((namespace.clone(), name.clone()), url.to_owned());
        let user = User {
            kind: "HelmRepository".into(),
            namespace,
            name: name.clone(),
            chart: String::new(),
            version: String::new(),
        };
        use_(url, Some(&name), Some(user), false);
    }
    for release in helm_releases {
        let (namespace, name) = meta(release);
        let chart = &release["spec"]["chart"]["spec"];
        let source = &chart["sourceRef"];
        if source["kind"] != "HelmRepository" {
            continue;
        }
        let source_namespace = source["namespace"]
            .as_str()
            .map_or(namespace.clone(), str::to_owned);
        let Some(url) = flux_urls.get(&(source_namespace, text(&source["name"]))) else {
            continue;
        };
        let user = User {
            kind: "HelmRelease".into(),
            namespace,
            name,
            chart: text(&chart["chart"]),
            version: text(&chart["version"]),
        };
        use_(url, None, Some(user), false);
    }

    for repository in added {
        use_(&repository.url, Some(&repository.name), None, true);
    }
    repositories.into_values().collect()
}

/// Whether the credentials of `repository` may go to `target`: only over HTTPS, or HTTP to this computer, and only to
/// that repository. For an HTTP repository, the same scheme, host and port, under its path. For an OCI one, its
/// registry, whose API and token paths are not under the repository path.
pub fn in_scope(repository: &Url, target: &Url) -> bool {
    if !secure(target) || target.host_str() != repository.host_str() {
        return false;
    }
    if repository.scheme() == "oci" {
        return target.scheme() == registry_scheme(repository)
            && target.port_or_known_default()
                == registry(repository)
                    .ok()
                    .and_then(|url| url.port_or_known_default());
    }
    let prefix = repository.path().trim_end_matches('/');
    target.scheme() == repository.scheme()
        && target.port_or_known_default() == repository.port_or_known_default()
        && (target.path() == prefix || target.path().starts_with(&format!("{prefix}/")))
}

/// Whether the token realm of a challenge gets the credentials: the registry operator names it, so any realm over
/// HTTPS (HTTP to this computer) does, but only when the registry itself challenged, not a host a redirect led to.
fn realm_gets_credentials(repository: &Url, challenger: &Url, realm: &Url) -> bool {
    secure(realm) && in_scope(repository, challenger)
}

fn secure(url: &Url) -> bool {
    match url.scheme() {
        "https" => true,
        "http" => loopback(url),
        _ => false,
    }
}

fn loopback(url: &Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(domain)) => domain == "localhost",
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

/// Plain HTTP for a registry on this computer, as `helm --plain-http` would; HTTPS otherwise.
fn registry_scheme(repository: &Url) -> &'static str {
    if loopback(repository) {
        "http"
    } else {
        "https"
    }
}

fn registry(repository: &Url) -> Result<Url, ConnectError> {
    let host = repository.host_str().unwrap_or_default();
    let port = repository
        .port()
        .map(|port| format!(":{port}"))
        .unwrap_or_default();
    Url::parse(&format!("{}://{host}{port}/", registry_scheme(repository)))
        .map_err(|_| failed("The repository URL names no host."))
}

fn failed(message: impl Into<String>) -> ConnectError {
    ConnectError::Failed {
        message: message.into(),
    }
}

fn parse(url: &str) -> Result<Url, ConnectError> {
    Url::parse(&normalize(url)).map_err(|_| failed(format!("{url} is not a URL.")))
}

/// The charts of an HTTP repository, from its `index.yaml`.
pub async fn charts(
    url: &str,
    credentials: Option<&Credentials>,
) -> Result<Vec<Chart>, ConnectError> {
    let index = index(url, credentials).await?;
    Ok(index
        .entries
        .into_iter()
        .filter_map(|(name, versions)| {
            let newest = versions.first()?;
            Some(Chart {
                version: newest.version.clone(),
                app_version: newest.app_version.clone(),
                description: newest.description.clone(),
                versions: versions.len(),
                name,
            })
        })
        .collect())
}

/// The versions of `chart`, newest first: from the `index.yaml` of an HTTP repository, the tags of an OCI one.
pub async fn versions(
    url: &str,
    chart: &str,
    credentials: Option<&Credentials>,
) -> Result<Vec<Version>, ConnectError> {
    let repository = parse(url)?;
    if repository.scheme() == "oci" {
        let mut registry = Registry::new(&repository, credentials)?;
        return registry.tags(chart).await;
    }
    let mut index = index(url, credentials).await?;
    index
        .entries
        .remove(chart)
        .ok_or_else(|| failed(format!("The repository has no chart {chart}.")))
}

/// The README and the default values of `chart` at `version`, read from its archive.
pub async fn files(
    url: &str,
    chart: &str,
    version: &str,
    credentials: Option<&Credentials>,
) -> Result<Files, ConnectError> {
    unpack(&archive(url, chart, version, credentials).await?)
}

/// The chart archive (`.tgz`) of `chart` at `version`.
pub async fn archive(
    url: &str,
    chart: &str,
    version: &str,
    credentials: Option<&Credentials>,
) -> Result<Vec<u8>, ConnectError> {
    let repository = parse(url)?;
    if repository.scheme() == "oci" {
        let mut registry = Registry::new(&repository, credentials)?;
        return registry.archive(chart, version).await;
    }
    let entry = versions(url, chart, credentials)
        .await?
        .into_iter()
        .find(|entry| entry.version == version)
        .ok_or_else(|| {
            failed(format!(
                "The repository has no version {version} of {chart}."
            ))
        })?;
    let link = entry
        .urls
        .first()
        .ok_or_else(|| failed(format!("The index gives no archive for {chart} {version}.")))?;
    let target = base(&repository).join(link).map_err(|_| {
        failed(format!(
            "The index gives an archive link that is not a URL: {link}"
        ))
    })?;
    let authorization = credentials.map(basic);
    fetch(
        &repository,
        &target,
        authorization.as_deref(),
        "*/*",
        ARCHIVE_LIMIT,
    )
    .await?
    .ok()
}

/// The repository URL with a trailing slash, so relative links resolve under it as helm resolves them.
fn base(repository: &Url) -> Url {
    let mut base = repository.clone();
    if !base.path().ends_with('/') {
        base.set_path(&format!("{}/", base.path()));
    }
    base
}

async fn index(url: &str, credentials: Option<&Credentials>) -> Result<Index, ConnectError> {
    let repository = parse(url)?;
    if repository.scheme() == "oci" {
        return Err(failed(
            "An OCI registry lists no charts: open one by its name.",
        ));
    }
    let target = base(&repository)
        .join("index.yaml")
        .map_err(|_| failed("The repository URL is not a URL."))?;
    let authorization = credentials.map(basic);
    let body = fetch(
        &repository,
        &target,
        authorization.as_deref(),
        "*/*",
        INDEX_LIMIT,
    )
    .await?
    .ok()?;
    read_index(&body)
}

fn read_index(body: &[u8]) -> Result<Index, ConnectError> {
    let text = std::str::from_utf8(body)
        .map_err(|_| failed("The index.yaml of the repository is not text."))?;
    serde_saphyr::from_str(text).map_err(|error| {
        failed(format!(
            "The index.yaml of the repository cannot be read: {error}"
        ))
    })
}

fn basic(credentials: &Credentials) -> String {
    let pair = format!("{}:{}", credentials.username, credentials.password);
    format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(pair)
    )
}

/// An answer, its body bounded.
struct Answer {
    status: StatusCode,
    headers: HeaderMap,
    body: Vec<u8>,
    url: Url,
}

impl Answer {
    /// The body of a success, or the error of the status in plain words.
    fn ok(self) -> Result<Vec<u8>, ConnectError> {
        match self.status {
            status if status.is_success() => Ok(self.body),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(failed(format!(
                "The repository refused access ({}): set its credentials.",
                self.status
            ))),
            StatusCode::NOT_FOUND => Err(failed(format!("Nothing at {} (404).", self.url))),
            status => Err(failed(format!("{} answered {status}.", self.url))),
        }
    }
}

/// GETs `url`, following redirects by hand: `authorization` goes along only to the hops in the scope of `repository`,
/// so a redirect to another origin never carries it. A body over `limit` bytes is refused.
async fn fetch(
    repository: &Url,
    url: &Url,
    authorization: Option<&str>,
    accept: &str,
    limit: usize,
) -> Result<Answer, ConnectError> {
    tokio::time::timeout(TIMEOUT, async {
        let mut url = url.clone();
        for _ in 0..=REDIRECTS {
            let answer = get(
                &url,
                authorization.filter(|_| in_scope(repository, &url)),
                accept,
                limit,
            )
            .await?;
            match answer.headers.get(header::LOCATION) {
                Some(location) if answer.status.is_redirection() => {
                    let location = location.to_str().unwrap_or_default();
                    url = url.join(location).map_err(|_| {
                        failed(format!("{url} redirects to something that is not a URL."))
                    })?;
                }
                _ => return Ok(answer),
            }
        }
        Err(failed(format!(
            "{url} redirects more than {REDIRECTS} times."
        )))
    })
    .await
    .map_err(|_| {
        failed(format!(
            "{url} did not answer within {} s.",
            TIMEOUT.as_secs()
        ))
    })?
}

async fn get(
    url: &Url,
    authorization: Option<&str>,
    accept: &str,
    limit: usize,
) -> Result<Answer, ConnectError> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err(failed(format!("{url} is not an HTTP URL.")));
    }
    let origin: http::Uri = url
        .origin()
        .ascii_serialization()
        .parse()
        .map_err(|_| failed(format!("{url} is not a URL.")))?;
    let client = Client::try_from(Config::new(origin))?;
    let path = &url[url::Position::BeforePath..];
    let mut request = http::Request::get(path).header(header::ACCEPT, accept);
    if let Some(authorization) = authorization {
        request = request.header(header::AUTHORIZATION, authorization);
    }
    let request = request
        .body(kube::client::Body::empty())
        .map_err(kube::Error::HttpError)?;
    let response = client.send(request).await.map_err(|error| {
        let cause = std::iter::successors(Some(&error as &dyn std::error::Error), |e| e.source())
            .last()
            .map(ToString::to_string)
            .unwrap_or_default();
        failed(format!("{url} is unreachable: {cause}"))
    })?;
    let (parts, body) = response.into_parts();
    // An error page needs no more than its status.
    let limit = if parts.status.is_success() {
        limit
    } else {
        64 << 10
    };
    let body = http_body_util::Limited::new(body, limit)
        .collect()
        .await
        .map_err(|_| failed(format!("{url} answered more than {} MiB.", limit >> 20)))?
        .to_bytes()
        .to_vec();
    Ok(Answer {
        status: parts.status,
        headers: parts.headers,
        body,
        url: url.clone(),
    })
}

/// An OCI registry, through its HTTP API (OCI distribution spec), with the token it hands out after a challenge.
struct Registry<'a> {
    repository: Url,
    registry: Url,
    credentials: Option<&'a Credentials>,
    authorization: Option<String>,
}

impl<'a> Registry<'a> {
    fn new(repository: &Url, credentials: Option<&'a Credentials>) -> Result<Self, ConnectError> {
        Ok(Self {
            registry: registry(repository)?,
            repository: repository.clone(),
            credentials,
            authorization: None,
        })
    }

    /// The registry name of `chart`: the repository path, then the chart.
    fn name(&self, chart: &str) -> Result<String, ConnectError> {
        if chart.is_empty() || chart.split('/').any(|part| part.is_empty() || part == "..") {
            return Err(failed(format!("{chart} is not a chart name.")));
        }
        let path = self.repository.path().trim_matches('/');
        Ok(if path.is_empty() {
            chart.to_owned()
        } else {
            format!("{path}/{chart}")
        })
    }

    /// GETs `path` on the registry, answering its challenge once: a Bearer one with a token from its realm, a Basic one
    /// with the credentials.
    async fn get(
        &mut self,
        path: &str,
        accept: &str,
        limit: usize,
    ) -> Result<Answer, ConnectError> {
        let url = self
            .registry
            .join(path)
            .map_err(|_| failed(format!("{path} is not a registry path.")))?;
        let answer = fetch(
            &self.repository,
            &url,
            self.authorization.as_deref(),
            accept,
            limit,
        )
        .await?;
        if answer.status != StatusCode::UNAUTHORIZED || self.authorization.is_some() {
            return Ok(answer);
        }
        let challenge = answer
            .headers
            .get(header::WWW_AUTHENTICATE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        self.authorization = Some(match challenge.split_once(' ') {
            Some((scheme, parameters)) if scheme.eq_ignore_ascii_case("bearer") => {
                format!(
                    "Bearer {}",
                    self.token(&answer.url, &challenge_parameters(parameters))
                        .await?
                )
            }
            _ => match self.credentials {
                Some(credentials) => basic(credentials),
                None => return Ok(answer),
            },
        });
        fetch(
            &self.repository,
            &url,
            self.authorization.as_deref(),
            accept,
            limit,
        )
        .await
    }

    /// A token from the realm of the challenge. The credentials go along only when the realm is the registry itself.
    async fn token(
        &self,
        challenger: &Url,
        parameters: &BTreeMap<String, String>,
    ) -> Result<String, ConnectError> {
        let realm = parameters
            .get("realm")
            .and_then(|realm| Url::parse(realm).ok())
            .ok_or_else(|| {
                failed("The registry asked for a token without saying where to get it.")
            })?;
        let mut url = realm.clone();
        for key in ["service", "scope"] {
            if let Some(value) = parameters.get(key) {
                url.query_pairs_mut().append_pair(key, value);
            }
        }
        let authorization = self
            .credentials
            .filter(|_| realm_gets_credentials(&self.repository, challenger, &realm))
            .map(basic);
        // The realm is the scope of this request, so a redirect away from it drops the credentials.
        let body = fetch(
            &realm,
            &url,
            authorization.as_deref(),
            "application/json",
            JSON_LIMIT,
        )
        .await?
        .ok()?;
        let answer: Value = serde_json::from_slice(&body).unwrap_or_default();
        answer["token"]
            .as_str()
            .or(answer["access_token"].as_str())
            .map(str::to_owned)
            .ok_or_else(|| failed("The registry gave no token."))
    }

    async fn tags(&mut self, chart: &str) -> Result<Vec<Version>, ConnectError> {
        let name = self.name(chart)?;
        let mut next = Some(format!("/v2/{name}/tags/list?n=1000"));
        let mut tags = Vec::new();
        for _ in 0..TAG_PAGES {
            let Some(path) = next.take() else { break };
            let answer = self.get(&path, "application/json", JSON_LIMIT).await?;
            next = answer
                .headers
                .get(header::LINK)
                .and_then(|link| link.to_str().ok())
                .and_then(|link| link.strip_prefix('<')?.split_once('>'))
                .filter(|(_, rest)| rest.contains("rel=\"next\""))
                .map(|(path, _)| path.to_owned());
            let page: Value = serde_json::from_slice(&answer.ok()?)
                .map_err(|_| failed("The registry answered a tag list that is not JSON."))?;
            tags.extend(
                page["tags"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(str::to_owned),
            );
        }
        Ok(newest_first(tags)
            .into_iter()
            .map(|version| Version {
                version,
                app_version: String::new(),
                created: String::new(),
                description: String::new(),
                urls: vec![],
            })
            .collect())
    }

    async fn archive(&mut self, chart: &str, version: &str) -> Result<Vec<u8>, ConnectError> {
        let name = self.name(chart)?;
        if version.is_empty()
            || !version
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "._-+".contains(c))
        {
            return Err(failed(format!("{version} is not a version.")));
        }
        // OCI tags cannot hold a +, which helm writes as _.
        let tag = version.replace('+', "_");
        let manifest = self
            .get(
                &format!("/v2/{name}/manifests/{tag}"),
                "application/vnd.oci.image.manifest.v1+json",
                JSON_LIMIT,
            )
            .await?
            .ok()?;
        let manifest: Value = serde_json::from_slice(&manifest)
            .map_err(|_| failed("The registry answered a manifest that is not JSON."))?;
        let digest = manifest["layers"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|layer| layer["mediaType"] == HELM_LAYER)
            .and_then(|layer| layer["digest"].as_str())
            .filter(|digest| {
                digest
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == ':')
            })
            .ok_or_else(|| failed(format!("{chart} {version} is not a Helm chart.")))?;
        self.get(
            &format!("/v2/{name}/blobs/{digest}"),
            HELM_LAYER,
            ARCHIVE_LIMIT,
        )
        .await?
        .ok()
    }
}

/// The `key="value"` pairs of a `WWW-Authenticate` challenge, whose values may hold commas.
fn challenge_parameters(text: &str) -> BTreeMap<String, String> {
    let mut parameters = BTreeMap::new();
    let mut rest = text.trim();
    while let Some((key, after)) = rest.split_once('=') {
        let key = key
            .trim()
            .trim_start_matches(',')
            .trim()
            .to_ascii_lowercase();
        let (value, after) = match after.strip_prefix('"') {
            Some(quoted) => quoted.split_once('"').unwrap_or((quoted, "")),
            None => after.split_once(',').unwrap_or((after, "")),
        };
        parameters.insert(key, value.to_owned());
        rest = after.trim_start_matches(',').trim();
    }
    parameters
}

/// Semantic versions newest first, then the other tags as they came.
fn newest_first(tags: Vec<String>) -> Vec<String> {
    let version = |tag: &str| {
        semver::Version::parse(tag.trim_start_matches('v').replace('_', "+").as_str()).ok()
    };
    let (mut versions, others): (Vec<_>, Vec<_>) =
        tags.into_iter().partition(|tag| version(tag).is_some());
    versions.sort_by_key(|tag| std::cmp::Reverse(version(tag)));
    versions
        .into_iter()
        .chain(others)
        .map(|tag| tag.replace('_', "+"))
        .collect()
}

/// The README and the `values.yaml` at the top of the chart directory of a `.tgz`, each cut at 1 MiB.
fn unpack(archive: &[u8]) -> Result<Files, ConnectError> {
    let unreadable = |_| failed("The chart archive cannot be read.");
    let gzip = flate2::read::GzDecoder::new(archive).take(UNPACKED_LIMIT);
    let mut tar = tar::Archive::new(gzip);
    let mut files = Files::default();
    let (mut readme, mut values) = (false, false);
    for entry in tar.entries().map_err(unreadable)? {
        let mut entry = entry.map_err(unreadable)?;
        let path = entry.path().map_err(unreadable)?.into_owned();
        let parts: Vec<_> = path.components().collect();
        let [
            std::path::Component::Normal(_),
            std::path::Component::Normal(file),
        ] = parts[..]
        else {
            continue;
        };
        let target = match file.to_str() {
            Some("values.yaml") if !values => {
                values = true;
                &mut files.values
            }
            Some("README.md") if !readme => {
                readme = true;
                &mut files.readme
            }
            _ => continue,
        };
        let mut bytes = Vec::new();
        (&mut entry)
            .take(FILE_LIMIT)
            .read_to_end(&mut bytes)
            .map_err(unreadable)?;
        *target = String::from_utf8_lossy(&bytes).into_owned();
        if entry.size() > FILE_LIMIT {
            target.push_str("\n\n[cut at 1 MiB]");
        }
        if readme && values {
            break;
        }
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn repositories_come_from_applications_and_flux_merged_with_the_added_ones() {
        let applications = [
            json!({ "metadata": { "namespace": "argocd", "name": "grafana" }, "spec": {
                "source": { "repoURL": "https://grafana.github.io/helm-charts/", "chart": "grafana", "targetRevision": "8.5.0" } } }),
            json!({ "metadata": { "namespace": "argocd", "name": "multi" }, "spec": { "sources": [
                { "repoURL": "https://git.example.com/apps.git", "path": "web" },
                { "repoURL": "ghcr.io/acme/charts", "chart": "api", "targetRevision": "1.*" } ] } }),
        ];
        let helm_repositories = [
            json!({ "metadata": { "namespace": "flux-system", "name": "podinfo" }, "spec": { "url": "https://stefanprodan.github.io/podinfo" } }),
            // Flux requires the oci:// scheme of a HelmRepository of type oci.
            json!({ "metadata": { "namespace": "flux-system", "name": "acme" }, "spec": { "type": "oci", "url": "oci://ghcr.io/acme/flux" } }),
        ];
        let helm_releases = [
            json!({ "metadata": { "namespace": "apps", "name": "podinfo" }, "spec": { "chart": { "spec": {
                "chart": "podinfo", "version": "6.x", "sourceRef": { "kind": "HelmRepository", "name": "podinfo", "namespace": "flux-system" } } } } }),
            json!({ "metadata": { "namespace": "apps", "name": "from-git" }, "spec": { "chart": { "spec": {
                "chart": "./chart", "sourceRef": { "kind": "GitRepository", "name": "apps" } } } } }),
        ];
        let added = [
            Added {
                name: "mine".into(),
                url: "https://grafana.github.io/helm-charts".into(),
            },
            Added {
                name: "bitnami".into(),
                url: "oci://registry-1.docker.io/bitnamicharts".into(),
            },
        ];
        let repositories = merge(&applications, &helm_repositories, &helm_releases, &added);
        let summary: Vec<_> = repositories
            .iter()
            .map(|repository| {
                let users: Vec<_> = repository
                    .users
                    .iter()
                    .map(|user| {
                        format!(
                            "{} {}/{} {} {}",
                            user.kind, user.namespace, user.name, user.chart, user.version
                        )
                    })
                    .collect();
                (
                    repository.name.as_str(),
                    repository.url.as_str(),
                    repository.added,
                    users,
                )
            })
            .collect();
        assert_eq!(
            summary,
            [
                (
                    "mine",
                    "https://grafana.github.io/helm-charts",
                    true,
                    vec!["Application argocd/grafana grafana 8.5.0".to_owned()]
                ),
                (
                    "podinfo",
                    "https://stefanprodan.github.io/podinfo",
                    false,
                    vec![
                        "HelmRepository flux-system/podinfo  ".to_owned(),
                        "HelmRelease apps/podinfo podinfo 6.x".to_owned()
                    ]
                ),
                (
                    "ghcr.io/acme/charts",
                    "oci://ghcr.io/acme/charts",
                    false,
                    vec!["Application argocd/multi api 1.*".to_owned()]
                ),
                (
                    "acme",
                    "oci://ghcr.io/acme/flux",
                    false,
                    vec!["HelmRepository flux-system/acme  ".to_owned()]
                ),
                (
                    "bitnami",
                    "oci://registry-1.docker.io/bitnamicharts",
                    true,
                    vec![]
                ),
            ]
        );
    }

    #[test]
    fn credentials_go_only_to_their_own_repository_over_https_or_to_this_computer() {
        let repository = url("https://charts.example.com/stable");
        for target in [
            "https://charts.example.com/stable/index.yaml",
            "https://charts.example.com:443/stable/charts/a-1.0.0.tgz",
            "https://charts.example.com/stable",
        ] {
            assert!(in_scope(&repository, &url(target)), "{target} is in scope");
        }
        for target in [
            "http://charts.example.com/stable/index.yaml",
            "https://charts.example.com/stable-evil/index.yaml",
            "https://charts.example.com/other/index.yaml",
            "https://charts.example.com:8443/stable/index.yaml",
            "https://evil.example.com/stable/index.yaml",
            "https://charts.example.com.evil.com/stable/index.yaml",
            "https://objects.githubusercontent.com/stable/a.tgz",
        ] {
            assert!(
                !in_scope(&repository, &url(target)),
                "{target} is out of scope"
            );
        }

        let plain = url("http://charts.example.com/stable");
        assert!(
            !in_scope(&plain, &url("http://charts.example.com/stable/index.yaml")),
            "plain HTTP to another computer"
        );
        let local = url("http://127.0.0.1:8080");
        assert!(in_scope(&local, &url("http://127.0.0.1:8080/index.yaml")));
        assert!(!in_scope(&local, &url("http://127.0.0.1:9090/index.yaml")));
        assert!(in_scope(
            &url("http://localhost:5000/c"),
            &url("http://localhost:5000/c/index.yaml")
        ));

        let oci = url("oci://ghcr.io/acme/charts");
        assert!(in_scope(
            &oci,
            &url("https://ghcr.io/v2/acme/charts/api/tags/list")
        ));
        assert!(
            in_scope(&oci, &url("https://ghcr.io/token?scope=x")),
            "a realm on the registry"
        );
        assert!(!in_scope(&oci, &url("http://ghcr.io/token")));
        assert!(
            !in_scope(&oci, &url("https://auth.docker.io/token")),
            "a realm elsewhere"
        );
        assert!(
            !in_scope(
                &oci,
                &url("https://pkg-containers.githubusercontent.com/blob")
            ),
            "a blob redirect"
        );
        assert!(in_scope(
            &url("oci://localhost:5000/charts"),
            &url("http://localhost:5000/v2/charts/a/tags/list")
        ));
    }

    #[test]
    fn the_token_realm_a_registry_names_gets_the_credentials_over_https_only() {
        let hub = url("oci://registry-1.docker.io/bitnamicharts");
        let challenger = url("https://registry-1.docker.io/v2/bitnamicharts/redis/tags/list");
        assert!(
            realm_gets_credentials(&hub, &challenger, &url("https://auth.docker.io/token")),
            "another https realm"
        );
        let ghcr = url("oci://ghcr.io/acme/charts");
        assert!(
            realm_gets_credentials(
                &ghcr,
                &url("https://ghcr.io/v2/acme/charts/api/tags/list"),
                &url("https://ghcr.io/token")
            ),
            "the registry's own realm"
        );
        assert!(
            !realm_gets_credentials(&hub, &challenger, &url("http://auth.docker.io/token")),
            "plain HTTP realm"
        );
        assert!(realm_gets_credentials(
            &url("oci://localhost:5000/c"),
            &url("http://localhost:5000/v2/c/a/tags/list"),
            &url("http://localhost:5000/token")
        ));
        let cdn = url("https://production.cloudflare.docker.com/blob");
        assert!(
            !realm_gets_credentials(&hub, &cdn, &url("https://auth.docker.io/token")),
            "a challenge from a host a redirect led to"
        );
    }

    #[tokio::test]
    async fn a_redirect_to_another_origin_drops_the_credentials() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        // Two servers on this computer: the repository, which redirects, and another origin, which records what it got.
        let repository = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let other = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let other_port = other.local_addr().unwrap().port();
        let serve = |listener: tokio::net::TcpListener, answer: String| async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = vec![0; 4096];
            let read = socket.read(&mut request).await.unwrap();
            socket.write_all(answer.as_bytes()).await.unwrap();
            String::from_utf8_lossy(&request[..read]).to_ascii_lowercase()
        };
        let redirect = format!(
            "HTTP/1.1 302 Found\r\nlocation: http://127.0.0.1:{other_port}/a.tgz\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
        );
        let repository_url = url(&format!(
            "http://127.0.0.1:{}",
            repository.local_addr().unwrap().port()
        ));
        let first = tokio::spawn(serve(repository, redirect));
        let second = tokio::spawn(serve(
            other,
            "HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok".into(),
        ));
        let target = repository_url.join("/charts/a.tgz").unwrap();
        let answer = fetch(
            &repository_url,
            &target,
            Some("Basic c2VjcmV0"),
            "*/*",
            1024,
        )
        .await
        .unwrap();
        assert_eq!(answer.ok().unwrap(), b"ok");
        assert!(
            first
                .await
                .unwrap()
                .contains("authorization: basic c2vjcmv0")
        );
        assert!(!second.await.unwrap().contains("authorization"));
    }

    #[test]
    fn versions_come_from_the_index_newest_first_with_their_dates_and_app_versions() {
        let index = read_index(
            br#"apiVersion: v1
entries:
  e2e-config:
    - apiVersion: v2
      name: e2e-config
      version: 0.2.0
      appVersion: 1.16
      created: "2026-11-20T10:00:00Z"
      description: A test chart
      urls: [e2e-config-0.2.0.tgz]
      unknown: { field: true }
    - { apiVersion: v2, name: e2e-config, version: 0.1.0, urls: [e2e-config-0.1.0.tgz] }
generated: "2026-11-20T10:00:00Z"
"#,
        )
        .unwrap();
        let versions = &index.entries["e2e-config"];
        assert_eq!(
            versions
                .iter()
                .map(|v| (
                    v.version.as_str(),
                    v.app_version.as_str(),
                    v.created.as_str()
                ))
                .collect::<Vec<_>>(),
            [("0.2.0", "1.16", "2026-11-20T10:00:00Z"), ("0.1.0", "", "")]
        );
        assert_eq!(versions[0].urls, ["e2e-config-0.2.0.tgz"]);
        assert!(read_index(b"entries: [not, a, map]").is_err());
    }

    #[test]
    fn tags_sort_newest_first_and_challenges_keep_their_commas() {
        assert_eq!(
            newest_first(vec![
                "1.2.0".into(),
                "latest".into(),
                "1.10.0".into(),
                "v1.9.0".into(),
                "1.10.0_build.1".into()
            ]),
            ["1.10.0+build.1", "1.10.0", "v1.9.0", "1.2.0", "latest"]
        );
        let parameters = challenge_parameters(
            r#"realm="https://ghcr.io/token",service="ghcr.io",scope="repository:acme/charts/api:pull,push""#,
        );
        assert_eq!(parameters["realm"], "https://ghcr.io/token");
        assert_eq!(parameters["scope"], "repository:acme/charts/api:pull,push");
    }

    fn tgz(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut builder = tar::Builder::new(flate2::write::GzEncoder::new(
            Vec::new(),
            flate2::Compression::fast(),
        ));
        for (path, data) in files {
            let mut header = tar::Header::new_gnu();
            header.set_size(data.len() as u64);
            header.set_mode(0o644);
            builder.append_data(&mut header, path, *data).unwrap();
        }
        builder.into_inner().unwrap().finish().unwrap()
    }

    #[test]
    fn the_readme_and_values_come_from_the_top_of_the_chart_directory_cut_at_1_mib() {
        let big = vec![b'a'; (FILE_LIMIT + 10) as usize];
        let files = unpack(&tgz(&[
            ("demo/Chart.yaml", b"name: demo"),
            ("demo/values.yaml", b"replicas: 1\n"),
            ("demo/charts/sub/values.yaml", b"nested: true\n"),
            ("demo/readme.txt", b"not the README"),
            ("demo/README.md", &big),
            ("demo/values.yaml", b"a second one, after both were found\n"),
        ]))
        .unwrap();
        assert_eq!(files.values, "replicas: 1\n");
        assert!(files.readme.ends_with("[cut at 1 MiB]"));
        assert_eq!(
            files.readme.len(),
            FILE_LIMIT as usize + "\n\n[cut at 1 MiB]".len()
        );
        assert!(unpack(b"not a gzip").is_err());

        // A small archive that expands past the bound is read no further.
        let zeros = vec![0; UNPACKED_LIMIT as usize + 1];
        let bomb = tgz(&[
            ("demo/filler.bin", &zeros),
            ("demo/values.yaml", b"late: true\n"),
        ]);
        assert!(bomb.len() < 1 << 20);
        assert!(unpack(&bomb).map_or(true, |files| files.values.is_empty()));
    }
}
