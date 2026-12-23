use super::{
    API, GitHub, GitHubError, Repository, Result, Revision, UNEXPECTED_RESPONSE, checked, send,
};
use crate::image_viewer::{ImageViewers, show_image_viewer};
use diffest_core::{Application, FileDetails, FileDetailsSource, FileRead, FileVersionDetails};
use reqwest::{Url, header::LOCATION};
use serde::Deserialize;
use serde_json::Value;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State, WebviewWindow};

const FILE_UNAVAILABLE: &str = "Diff unavailable from GitHub";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullFileSource {
    account_id: Option<u64>,
    repository: Repository,
    number: u32,
    revision: Revision,
    merge_base: Option<String>,
    head_repository: Option<Repository>,
    path: String,
    previous_path: Option<String>,
    status: char,
}

#[derive(Deserialize)]
struct Commit {
    sha: String,
}

#[derive(Deserialize)]
struct Compare {
    merge_base_commit: Commit,
}

fn commit_id(sha: &str) -> bool {
    sha.len() == 40 && sha.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn valid_path(path: &str) -> bool {
    path.split('/')
        .all(|segment| !matches!(segment, "" | "." | "..") && !segment.contains('\0'))
}

impl PullFileSource {
    fn validate(&self) -> Result<()> {
        self.repository.validate()?;
        if !commit_id(&self.revision.base)
            || !commit_id(&self.revision.head)
            || self
                .merge_base
                .as_deref()
                .is_some_and(|sha| !commit_id(sha))
            || !matches!(self.status, 'A' | 'D' | 'M' | 'R' | 'C')
            || !valid_path(&self.path)
            || self
                .previous_path
                .as_deref()
                .is_some_and(|path| !valid_path(path))
        {
            return Err(GitHubError::new(FILE_UNAVAILABLE));
        }
        Ok(())
    }

    fn before_path(&self) -> &str {
        self.previous_path.as_deref().unwrap_or(&self.path)
    }
}

impl GitHub {
    pub(super) async fn comparison_base(
        &self,
        repository: &Repository,
        revision: &Revision,
        token: Option<&str>,
    ) -> Result<String> {
        if !commit_id(&revision.base) || !commit_id(&revision.head) {
            return Err(GitHubError::new(UNEXPECTED_RESPONSE));
        }
        let path = format!(
            "/repos/{}/compare/{}...{}",
            repository.full_name, revision.base, revision.head
        );
        let comparison: Compare = self
            .json(
                self.rest_get(&path, token).query(&[("per_page", 1)]),
                FILE_UNAVAILABLE,
            )
            .await?;
        let sha = comparison.merge_base_commit.sha;
        commit_id(&sha)
            .then_some(sha)
            .ok_or_else(|| GitHubError::new(UNEXPECTED_RESPONSE))
    }

    async fn file_response(
        &self,
        repository: &Repository,
        token: Option<&str>,
        revision: &str,
        path: &str,
    ) -> Result<reqwest::Response> {
        let mut url = Url::parse(&format!("{API}/repos/{}/contents", repository.full_name))
            .map_err(|_| GitHubError::new(FILE_UNAVAILABLE))?;
        url.path_segments_mut()
            .map_err(|_| GitHubError::new(FILE_UNAVAILABLE))?
            .extend(path.split('/'));
        url.query_pairs_mut().append_pair("ref", revision);
        let request = self.rest_headers(self.client.get(url), "application/vnd.github.raw+json");
        let mut response = send(match token {
            Some(token) => request.bearer_auth(token),
            None => request,
        })
        .await?;
        if response.status().is_redirection() {
            let url = response
                .headers()
                .get(LOCATION)
                .and_then(|location| Url::parse(location.to_str().ok()?).ok())
                .filter(|url| {
                    url.scheme() == "https"
                        && url.port().is_none()
                        && url.username().is_empty()
                        && url.password().is_none()
                        && matches!(
                            url.host_str(),
                            Some(
                                "raw.githubusercontent.com"
                                    | "media.githubusercontent.com"
                                    | "objects.githubusercontent.com"
                            )
                        )
                })
                .ok_or_else(|| GitHubError::new(FILE_UNAVAILABLE))?;
            response = send(self.client.get(url)).await?;
        }
        checked(response, FILE_UNAVAILABLE)
    }

    pub(super) async fn download_version(
        &self,
        repository: &Repository,
        token: Option<&str>,
        revision: &str,
        path: &str,
        destination: PathBuf,
        remaining: &mut u64,
    ) -> Result<()> {
        use std::io::Write;
        if *remaining == 0 || !valid_path(path) || !commit_id(revision) {
            return Err(GitHubError::new(FILE_UNAVAILABLE));
        }
        let mut response = self
            .file_response(repository, token, revision, path)
            .await?;
        if response.content_length().is_some_and(|size| size > *remaining) {
            *remaining = 0;
            return Err(GitHubError::new(FILE_UNAVAILABLE));
        }
        let mut output =
            std::fs::File::create(destination).map_err(|_| GitHubError::new(FILE_UNAVAILABLE))?;
        while let Some(bytes) = response
            .chunk()
            .await
            .map_err(|_| GitHubError::new(FILE_UNAVAILABLE))?
        {
            let Some(left) = remaining.checked_sub(bytes.len() as u64) else {
                *remaining = 0;
                return Err(GitHubError::new(FILE_UNAVAILABLE));
            };
            *remaining = left;
            output
                .write_all(&bytes)
                .map_err(|_| GitHubError::new(FILE_UNAVAILABLE))?;
        }
        Ok(())
    }

    async fn pull_file_version(
        &self,
        repository: &Repository,
        token: Option<&str>,
        revision: &str,
        path: &str,
        read: FileRead,
    ) -> Result<FileVersionDetails> {
        let mut response = self
            .file_response(repository, token, revision, path)
            .await?;
        let size = response.content_length();
        if let Some(size) = size.filter(|&size| size > read.limit()) {
            return Ok(FileVersionDetails::from_content(path, size, None, read));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| GitHubError::new(FILE_UNAVAILABLE))?
        {
            if (bytes.len() + chunk.len()) as u64 > read.limit() {
                return Err(GitHubError::new("The file is too large to preview."));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(FileVersionDetails::from_content(
            path,
            bytes.len() as u64,
            Some(&bytes),
            read,
        ))
    }

    async fn remote_file_details(
        &self,
        source: &mut PullFileSource,
        read: FileRead,
    ) -> Result<FileDetails> {
        let repository = &source.repository;
        let (session, _) = self.review_session(source.account_id, repository).await?;
        let token = session
            .as_ref()
            .map(|session| session.access_token.as_str());
        let token = match token {
            Some(token) => match self.verify_repository(token, repository).await {
                Ok(()) => Some(token),
                Err(error) if !repository.public => return Err(error),
                Err(_) => None,
            },
            None => None,
        };
        let before = if source.status == 'A' {
            None
        } else {
            let start = match &source.merge_base {
                Some(start) => start.clone(),
                None => {
                    let start = self
                        .comparison_base(repository, &source.revision, token)
                        .await?;
                    source.merge_base = Some(start.clone());
                    start
                }
            };
            Some(
                self.pull_file_version(repository, token, &start, source.before_path(), read)
                    .await?,
            )
        };
        let after = if source.status == 'D' {
            None
        } else {
            let head = &source.revision.head;
            let original = self
                .pull_file_version(repository, token, head, &source.path, read)
                .await;
            Some(match (original, &source.head_repository) {
                (Err(_), Some(fork)) if !repository.public || fork.public => {
                    fork.validate()?;
                    if let Some(token) = token {
                        self.verify_repository(token, fork).await?;
                    }
                    self.pull_file_version(fork, token, head, &source.path, read)
                        .await?
                }
                (result, _) => result?,
            })
        };
        Ok(FileDetails { before, after })
    }
}

async fn file_details(
    github: &GitHub,
    app: AppHandle,
    checkout: PathBuf,
    mut source: PullFileSource,
    read: FileRead,
) -> Result<FileDetails> {
    source.validate()?;
    match github.remote_file_details(&mut source, read).await {
        Ok(details) => Ok(details),
        Err(error) if checkout.as_os_str().is_empty() => Err(error),
        Err(error) => tauri::async_runtime::spawn_blocking(move || {
            let app = app.state::<Application>();
            let start = app.prepare_pull_comparison(
                &checkout,
                &source.repository.full_name,
                source.number,
                [&source.revision.base, &source.revision.head],
                source.merge_base.as_deref(),
                source.status,
            )?;
            let details = app.read_file_versions(
                &checkout,
                FileDetailsSource::Comparison {
                    start,
                    end: source.revision.head,
                    path: source.path,
                    previous_path: source.previous_path,
                    path_bytes: None,
                    previous_path_bytes: None,
                    status: source.status,
                },
                read,
            )?;
            if [&details.before, &details.after]
                .into_iter()
                .flatten()
                .any(|version| version.byte_size.is_none() && version.format != Some("Submodule"))
            {
                return Err("The file versions are unavailable in the checkout.".to_owned());
            }
            Ok(details)
        })
        .await
        .ok()
        .and_then(std::result::Result::ok)
        .ok_or(error),
    }
}

#[tauri::command]
pub async fn github_read_file(
    github: State<'_, GitHub>,
    app: AppHandle,
    checkout: PathBuf,
    source: PullFileSource,
    text: bool,
) -> Result<FileDetails> {
    let read = if text {
        FileRead::DiffText
    } else {
        FileRead::Preview
    };
    file_details(&github, app, checkout, source, read).await
}

#[tauri::command]
pub async fn github_open_image_viewer(
    github: State<'_, GitHub>,
    viewers: State<'_, ImageViewers>,
    window: WebviewWindow,
    checkout: PathBuf,
    source: PullFileSource,
    options: Value,
) -> std::result::Result<(), String> {
    if window.label() != "main" {
        return Err("Open image viewers from the review window.".to_owned());
    }
    let details = file_details(
        &github,
        window.app_handle().clone(),
        checkout,
        source,
        FileRead::Preview,
    )
    .await
    .map_err(|error| error.message.to_owned())?;
    show_image_viewer(&window, &viewers, details, options)
}
