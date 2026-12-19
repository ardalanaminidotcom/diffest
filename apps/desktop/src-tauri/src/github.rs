pub mod pulls;

use diffest_core::{Application, Project};
use reqwest::{Client, RequestBuilder, Response, StatusCode};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};
use tokio::sync::Mutex;

const API: &str = "https://api.github.com";
const DEVICE_PAGE: &str = "https://github.com/login/device";
const TOKEN_URL: &str = "https://github.com/login/oauth/access_token";
const PAGE_SIZE: usize = 100;
const ACCESS_ERROR: &str = "Cannot access this repository with the current GitHub account. Check repository permissions and your organization’s OAuth App approval.";
const UNEXPECTED_RESPONSE: &str = "GitHub returned an unexpected response. Try again.";
const PRIVATE_ACCESS_REQUIRED: &str =
    "This repository is private. Connect GitHub with private repository access to open it.";
const PUBLIC_MISSING: &str = "GitHub could not find a public repository at this address. For a private repository, enable private repository access in GitHub Settings.";

type Result<T> = std::result::Result<T, GitHubError>;

#[derive(Serialize)]
pub struct GitHubError {
    kind: &'static str,
    message: &'static str,
}

impl GitHubError {
    fn new(message: &'static str) -> Self {
        Self {
            kind: "github",
            message,
        }
    }

    fn private_access_required() -> Self {
        Self {
            kind: "private_access_required",
            message: PRIVATE_ACCESS_REQUIRED,
        }
    }

    fn expired() -> Self {
        Self {
            kind: "session_expired",
            message: "Your GitHub session expired. Connect GitHub again.",
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    id: u64,
    login: String,
    #[serde(default)]
    private_repositories: bool,
}

#[derive(Deserialize, Serialize)]
struct Credentials {
    account: Account,
    access_token: String,
    refresh_token: Option<String>,
    expires_at: Option<u64>,
}

#[derive(Deserialize)]
struct OAuthToken {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    scope: Option<String>,
    error: Option<String>,
}

impl OAuthToken {
    fn repository_access(&self) -> Result<bool> {
        let mut public = false;
        for scope in self.scope.as_deref().unwrap_or_default().split([',', ' ']) {
            match scope {
                "repo" => return Ok(true),
                "public_repo" => public = true,
                _ => {}
            }
        }
        if public {
            Ok(false)
        } else {
            Err(GitHubError::new(
                "GitHub did not grant repository access. Check the OAuth App Client ID and consent.",
            ))
        }
    }

    fn credentials(self, account: Account) -> Result<Credentials> {
        Ok(Credentials {
            account,
            access_token: self.access_token.ok_or_else(GitHubError::expired)?,
            refresh_token: self.refresh_token,
            expires_at: self.expires_in.map(|seconds| now().saturating_add(seconds)),
        })
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[derive(Deserialize)]
struct OAuthDeviceCode {
    device_code: String,
    user_code: String,
    expires_in: u64,
    interval: u64,
}

struct PendingCode {
    private_repositories: bool,
    attempt: u64,
    secret: String,
    expires: Instant,
    next_poll: Instant,
    interval: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCode {
    attempt: u64,
    user_code: String,
    interval: u64,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum DevicePoll {
    Pending { interval: u64 },
    Connected { account: Account },
}

#[derive(Default)]
struct SignIn {
    attempt: u64,
    pending: Option<PendingCode>,
    account_epoch: u64,
}

pub struct GitHub {
    client: Client,
    client_id: Option<String>,
    auth: Mutex<SignIn>,
}

impl GitHub {
    pub fn new() -> std::result::Result<Self, reqwest::Error> {
        let client = Client::builder()
            .user_agent(concat!("Diffest/", env!("CARGO_PKG_VERSION")))
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .build()?;
        let client_id = std::env::var("DIFFEST_GITHUB_CLIENT_ID")
            .ok()
            .filter(|id| !id.is_empty())
            .or_else(|| {
                option_env!("DIFFEST_GITHUB_CLIENT_ID")
                    .filter(|id| !id.is_empty())
                    .map(str::to_owned)
            });
        Ok(Self {
            client,
            client_id,
            auth: Mutex::default(),
        })
    }

    fn client_id(&self) -> Result<&str> {
        self.client_id.as_deref().ok_or_else(|| GitHubError::new(
            "This Diffest build needs a GitHub OAuth App Client ID. Set DIFFEST_GITHUB_CLIENT_ID and restart Diffest.",
        ))
    }

    async fn keychain<T: Send + 'static>(
        &self,
        operation: impl FnOnce(keyring::Entry) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let service = format!("app.diffest.github.oauth.{}", self.client_id()?);
        tauri::async_runtime::spawn_blocking(move || {
            let entry =
                keyring::Entry::new(&service, "active-account").map_err(|_| credential_error())?;
            operation(entry)
        })
        .await
        .map_err(|_| credential_error())?
    }

    async fn load_credentials(&self) -> Result<Option<Credentials>> {
        self.keychain(|entry| match entry.get_password() {
            Ok(stored) => serde_json::from_str(&stored)
                .map(Some)
                .map_err(|_| credential_error()),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(credential_error()),
        })
        .await
    }

    async fn store_credentials(&self, credentials: &Credentials) -> Result<()> {
        let value = serde_json::to_string(credentials).map_err(|_| credential_error())?;
        self.keychain(move |entry| entry.set_password(&value).map_err(|_| credential_error()))
            .await
    }

    async fn delete_credentials(&self) -> Result<()> {
        self.keychain(|entry| match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(credential_error()),
        })
        .await
    }

    async fn oauth<T: DeserializeOwned>(&self, url: &str, form: &[(&str, &str)]) -> Result<T> {
        let response = send(
            self.client
                .post(url)
                .header("Accept", "application/json")
                .form(form),
        )
        .await?;
        if response.status().is_server_error() {
            return Err(GitHubError::new(
                "GitHub authorization is unavailable. Try again.",
            ));
        }
        decode(response).await
    }

    async fn current_credentials(&self, expected_id: Option<u64>) -> Result<Option<Credentials>> {
        let Some(credentials) = self.load_credentials().await? else {
            return Ok(None);
        };
        if expected_id.is_some_and(|id| credentials.account.id != id) {
            return Err(GitHubError::new("The active GitHub account changed."));
        }
        if credentials
            .expires_at
            .is_none_or(|expiry| expiry > now().saturating_add(60))
        {
            return Ok(Some(credentials));
        }

        let Some(refresh_token) = credentials.refresh_token.as_deref() else {
            self.delete_credentials().await?;
            return Err(GitHubError::expired());
        };
        let token: OAuthToken = self
            .oauth(
                TOKEN_URL,
                &[
                    ("client_id", self.client_id()?),
                    ("grant_type", "refresh_token"),
                    ("refresh_token", refresh_token),
                ],
            )
            .await?;
        if token.error.is_some() {
            self.delete_credentials().await?;
            return Err(GitHubError::expired());
        }
        if token.repository_access().ok() != Some(credentials.account.private_repositories) {
            self.delete_credentials().await?;
            return Err(GitHubError::expired());
        }
        let updated = token.credentials(credentials.account)?;
        self.store_credentials(&updated).await?;
        Ok(Some(updated))
    }

    async fn session(&self, id: u64) -> Result<Credentials> {
        let _auth = self.auth.lock().await;
        self.current_credentials(Some(id))
            .await?
            .ok_or_else(GitHubError::expired)
    }

    fn get(&self, path: &str, token: &str) -> RequestBuilder {
        self.rest_get(path, Some(token))
    }

    fn rest_get(&self, path: &str, token: Option<&str>) -> RequestBuilder {
        let request = self.api_headers(self.client.get(format!("{API}{path}")));
        match token {
            Some(token) => request.bearer_auth(token),
            None => request,
        }
    }

    fn api_request(&self, request: RequestBuilder, token: &str) -> RequestBuilder {
        self.api_headers(request).bearer_auth(token)
    }

    fn api_headers(&self, request: RequestBuilder) -> RequestBuilder {
        self.rest_headers(request, "application/vnd.github+json")
    }

    fn rest_headers(&self, request: RequestBuilder, accept: &'static str) -> RequestBuilder {
        request
            .header("Accept", accept)
            .header("X-GitHub-Api-Version", "2026-03-10")
    }

    async fn json<T: DeserializeOwned>(
        &self,
        request: RequestBuilder,
        missing: &'static str,
    ) -> Result<T> {
        decode(checked(send(request).await?, missing)?).await
    }

    async fn repositories(&self, session: &Credentials) -> Result<Vec<Repository>> {
        let mut repositories = Vec::new();
        let visibility = if session.account.private_repositories {
            "all"
        } else {
            "public"
        };
        for page in 1.. {
            let entries: Vec<RepositoryDetails> = self
                .json(
                    paged(
                        self.get("/user/repos", &session.access_token)
                            .query(&[("visibility", visibility), ("sort", "full_name")]),
                        page,
                    ),
                    "Cannot list repositories for this GitHub account.",
                )
                .await?;
            let count = entries.len();
            repositories.extend(
                entries
                    .into_iter()
                    .filter(|entry| session.account.private_repositories || entry.is_public())
                    .map(Repository::from),
            );
            if count < PAGE_SIZE {
                break;
            }
        }
        repositories.sort_unstable_by_key(|repo| repo.id);
        repositories.dedup_by_key(|repo| repo.id);
        repositories.sort_by_cached_key(|repo| repo.full_name.to_ascii_lowercase());
        Ok(repositories)
    }

    async fn repository_details(
        &self,
        full_name: &str,
        token: Option<&str>,
        missing: &'static str,
    ) -> Result<RepositoryDetails> {
        validate_repository_name(full_name)?;
        let found: RepositoryDetails = self
            .json(
                self.rest_get(&format!("/repos/{full_name}"), token),
                missing,
            )
            .await?;
        validate_repository_name(&found.full_name)?;
        Ok(found)
    }

    async fn verify_repository(&self, token: &str, repository: &Repository) -> Result<()> {
        let found = self
            .repository_details(&repository.full_name, Some(token), ACCESS_ERROR)
            .await?;
        if found.id == repository.id && (!repository.public || found.is_public()) {
            return Ok(());
        }
        Err(GitHubError {
            kind: "repository_access",
            message: ACCESS_ERROR,
        })
    }

    async fn public_repository(&self, full_name: &str) -> Result<Repository> {
        let found = self
            .repository_details(full_name, None, PUBLIC_MISSING)
            .await?;
        if !found.is_public() {
            return Err(GitHubError {
                kind: "public_repository_missing",
                message: PUBLIC_MISSING,
            });
        }
        Ok(found.into())
    }

    async fn verify_public_repository(&self, repository: &Repository) -> Result<()> {
        let found = self.public_repository(&repository.full_name).await?;
        if found.id != repository.id {
            return Err(GitHubError::new(PUBLIC_MISSING));
        }
        Ok(())
    }
}

fn credential_error() -> GitHubError {
    GitHubError::new(
        "Diffest could not access your system credential store. Unlock it and try again.",
    )
}

fn device_expired() -> GitHubError {
    GitHubError::new("The GitHub device code expired. Connect GitHub to get a new code.")
}

async fn send(request: RequestBuilder) -> Result<Response> {
    request.send().await.map_err(|_| {
        GitHubError::new("Could not connect to GitHub. Check your connection and try again.")
    })
}

async fn decode<T: DeserializeOwned>(response: Response) -> Result<T> {
    response
        .json()
        .await
        .map_err(|_| GitHubError::new(UNEXPECTED_RESPONSE))
}

fn checked(response: Response, missing: &'static str) -> Result<Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    if status == StatusCode::UNAUTHORIZED {
        return Err(GitHubError::expired());
    }
    if status == StatusCode::TOO_MANY_REQUESTS
        || response.headers().contains_key("retry-after")
        || response
            .headers()
            .get("x-ratelimit-remaining")
            .is_some_and(|value| value == "0")
    {
        return Err(GitHubError::new(
            "GitHub’s rate limit was reached. Try again in a few minutes.",
        ));
    }
    if status == StatusCode::NOT_FOUND || status == StatusCode::FORBIDDEN {
        if missing == ACCESS_ERROR {
            return Err(GitHubError {
                kind: "repository_access",
                message: ACCESS_ERROR,
            });
        }
        if missing == PUBLIC_MISSING {
            return Err(GitHubError {
                kind: "public_repository_missing",
                message: missing,
            });
        }
        return Err(GitHubError {
            kind: "resource_inaccessible",
            message: missing,
        });
    }
    Err(GitHubError::new(
        "GitHub could not complete the request. Try again.",
    ))
}

fn paged(request: RequestBuilder, page: usize) -> RequestBuilder {
    request.query(&[("per_page", PAGE_SIZE), ("page", page)])
}

#[derive(Deserialize)]
struct RepositoryDetails {
    id: u64,
    full_name: String,
    private: bool,
    visibility: Option<String>,
    parent: Option<RepositoryParent>,
}

impl RepositoryDetails {
    fn is_public(&self) -> bool {
        is_public_repository(self.private, self.visibility.as_deref())
    }
}

fn is_public_repository(private: bool, visibility: Option<&str>) -> bool {
    !private && visibility.is_none_or(|value| value == "public")
}

#[derive(Deserialize)]
struct RepositoryParent {
    full_name: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    id: u64,
    full_name: String,
    public: bool,
}

impl From<RepositoryDetails> for Repository {
    fn from(details: RepositoryDetails) -> Self {
        Self {
            public: details.is_public(),
            id: details.id,
            full_name: details.full_name,
        }
    }
}

impl Repository {
    fn validate(&self) -> Result<()> {
        validate_repository_name(&self.full_name)
    }
}

fn validate_repository_name(full_name: &str) -> Result<()> {
    let valid = |part: &str| {
        !part.is_empty()
            && part != "."
            && part != ".."
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
    };
    if full_name
        .split_once('/')
        .is_some_and(|(owner, repo)| valid(owner) && valid(repo))
    {
        Ok(())
    } else {
        Err(GitHubError::new("The GitHub repository name is invalid."))
    }
}

fn open_browser(url: &str) -> Result<()> {
    super::open_browser(url).map_err(GitHubError::new)
}

#[tauri::command]
pub fn github_open_device_page() -> Result<()> {
    open_browser(DEVICE_PAGE)
}

#[tauri::command]
pub fn github_open_organization_approval_help() -> Result<()> {
    open_browser(
        "https://docs.github.com/en/organizations/managing-oauth-access-to-your-organizations-data/approving-oauth-apps-for-your-organization",
    )
}

#[tauri::command]
pub fn github_open_on_web(repository: Repository, number: u32) -> Result<()> {
    repository.validate()?;
    open_browser(&format!(
        "https://github.com/{}/pull/{number}",
        repository.full_name
    ))
}

#[tauri::command]
pub async fn github_session(github: State<'_, GitHub>) -> Result<Option<Account>> {
    if github.client_id.is_none() {
        return Ok(None);
    }
    let _auth = github.auth.lock().await;
    Ok(github
        .current_credentials(None)
        .await?
        .map(|credentials| credentials.account))
}

#[tauri::command]
pub async fn github_begin_sign_in(
    github: State<'_, GitHub>,
    private_repositories: bool,
) -> Result<DeviceCode> {
    let mut auth = github.auth.lock().await;
    auth.pending = None;
    let client_id = github.client_id()?;
    let scope = if private_repositories {
        "repo offline_access"
    } else {
        "public_repo offline_access"
    };
    let code: OAuthDeviceCode = github.oauth("https://github.com/login/device/code", &[
        ("client_id", client_id),
        ("scope", scope),
    ]).await.map_err(|error| {
        if error.message == UNEXPECTED_RESPONSE {
            GitHubError::new("GitHub could not start device authorization. Check the OAuth App Client ID and enable device flow.")
        } else { error }
    })?;
    let interval = code.interval.max(1);
    auth.attempt += 1;
    let now = Instant::now();
    let attempt = auth.attempt;
    auth.pending = Some(PendingCode {
        private_repositories,
        attempt,
        secret: code.device_code,
        expires: now + Duration::from_secs(code.expires_in),
        next_poll: now + Duration::from_secs(interval),
        interval,
    });
    // Keep the code available if opening the default browser fails.
    let _ = open_browser(DEVICE_PAGE);
    Ok(DeviceCode {
        attempt,
        user_code: code.user_code,
        interval,
    })
}

#[tauri::command]
pub async fn github_poll_sign_in(github: State<'_, GitHub>, attempt: u64) -> Result<DevicePoll> {
    let mut auth = github.auth.lock().await;
    let Some(pending) = auth
        .pending
        .as_mut()
        .filter(|pending| pending.attempt == attempt)
    else {
        return Err(device_expired());
    };
    let now = Instant::now();
    if now >= pending.expires {
        auth.pending = None;
        return Err(device_expired());
    }
    if now < pending.next_poll {
        return Ok(DevicePoll::Pending {
            interval: pending.interval,
        });
    }

    let token: OAuthToken = github
        .oauth(
            TOKEN_URL,
            &[
                ("client_id", github.client_id()?),
                ("device_code", &pending.secret),
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ],
        )
        .await?;
    let error = match token.error.as_deref() {
        None => {
            let requested_private = pending.private_repositories;
            auth.pending = None;
            let private_repositories = token.repository_access()?;
            if private_repositories && !requested_private {
                return Err(GitHubError::new(
                    "GitHub returned private repository access. Revoke Diffest’s OAuth authorization on GitHub to connect with public access.",
                ));
            }
            let access_token = token.access_token.as_deref().ok_or_else(device_expired)?;
            let mut account: Account = github
                .json(
                    github.get("/user", access_token),
                    "Cannot identify the GitHub account.",
                )
                .await?;
            account.private_repositories = private_repositories;
            github
                .store_credentials(&token.credentials(account.clone())?)
                .await?;
            auth.account_epoch += 1;
            return Ok(DevicePoll::Connected { account });
        }
        Some("authorization_pending" | "slow_down") => {
            if token.error.as_deref() == Some("slow_down") {
                pending.interval += 5;
            }
            pending.next_poll = Instant::now() + Duration::from_secs(pending.interval);
            return Ok(DevicePoll::Pending {
                interval: pending.interval,
            });
        }
        Some("expired_token" | "token_expired") => device_expired(),
        Some("access_denied") => {
            GitHubError::new("GitHub authorization was declined. Connect GitHub to try again.")
        }
        _ => GitHubError::new("GitHub could not authorize Diffest. Connect GitHub to try again."),
    };
    auth.pending = None;
    Err(error)
}

#[tauri::command]
pub async fn github_cancel_sign_in(github: State<'_, GitHub>) -> Result<()> {
    github.auth.lock().await.pending = None;
    Ok(())
}

#[tauri::command]
pub async fn github_sign_out(github: State<'_, GitHub>) -> Result<()> {
    let mut auth = github.auth.lock().await;
    auth.pending = None;
    github.delete_credentials().await?;
    auth.account_epoch += 1;
    Ok(())
}

#[tauri::command]
pub async fn github_repositories(
    github: State<'_, GitHub>,
    account_id: u64,
) -> Result<Vec<Repository>> {
    let credentials = github.session(account_id).await?;
    github.repositories(&credentials).await
}

#[tauri::command]
pub async fn github_repository_parent(
    github: State<'_, GitHub>,
    full_name: String,
    account_id: Option<u64>,
) -> Result<Option<String>> {
    let session = match account_id {
        Some(id) => github.session(id).await.ok(),
        None => None,
    };
    let token = session
        .as_ref()
        .map(|session| session.access_token.as_str());
    let found = match github
        .repository_details(&full_name, token, ACCESS_ERROR)
        .await
    {
        Err(_) if token.is_some() => {
            github
                .repository_details(&full_name, None, PUBLIC_MISSING)
                .await?
        }
        result => result?,
    };
    Ok(found.parent.map(|parent| parent.full_name))
}

#[tauri::command]
pub async fn github_repository(
    github: State<'_, GitHub>,
    full_name: String,
    account_id: Option<u64>,
) -> Result<Repository> {
    let Some(account_id) = account_id else {
        return github.public_repository(&full_name).await;
    };
    let error = match github.session(account_id).await {
        Ok(session) if session.account.private_repositories => {
            match github
                .repository_details(&full_name, Some(&session.access_token), ACCESS_ERROR)
                .await
            {
                Ok(details) => return Ok(details.into()),
                Err(error) => error,
            }
        }
        Ok(_) => return github.public_repository(&full_name).await,
        Err(error) => error,
    };
    github
        .public_repository(&full_name)
        .await
        .map_err(|_| error)
}

#[tauri::command]
pub async fn github_add_project(
    github: State<'_, GitHub>,
    handle: AppHandle,
    account_id: Option<u64>,
    repository: Repository,
) -> Result<Project> {
    let owner = if repository.public {
        github.verify_public_repository(&repository).await?;
        None
    } else {
        let account_id = account_id.ok_or_else(|| GitHubError::private_access_required())?;
        let session = github.session(account_id).await?;
        if !session.account.private_repositories {
            return Err(GitHubError::private_access_required());
        }
        github
            .verify_repository(&session.access_token, &repository)
            .await?;
        Some(account_id)
    };
    let save_error = "Cannot save this GitHub repository in Projects.";
    tauri::async_runtime::spawn_blocking(move || {
        handle.state::<Application>().register_github_project(
            owner,
            repository.id,
            &repository.full_name,
        )
    })
    .await
    .map_err(|_| GitHubError::new(save_error))?
    .map_err(|_| GitHubError::new(save_error))
}

#[tauri::command]
pub async fn github_project_repository(
    github: State<'_, GitHub>,
    account_id: u64,
    repository_id: u64,
) -> Result<Repository> {
    let session = github.session(account_id).await?;
    github
        .repositories(&session)
        .await?
        .into_iter()
        .find(|repository| repository.id == repository_id)
        .ok_or(GitHubError {
            kind: "repository_access",
            message: ACCESS_ERROR,
        })
}
