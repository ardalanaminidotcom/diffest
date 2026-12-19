use super::{API, GitHub, GitHubError, Repository, Result, Revision, checked, commit_id, send};
use crate::image_viewer::{ImageViewers, show_image_viewer};
use diffest_core::{Application, FileDetails, FileRead, FileVersionDetails, PullRead};
use reqwest::{Url, header::LOCATION};
use serde::Deserialize;
use serde_json::Value;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State, WebviewWindow};

const FILE_UNAVAILABLE: &str = "Diff unavailable from GitHub";

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullFileSource {
    account_id: Option<u64>,
    repository: Repository,
    revision: Revision,
    merge_base: Option<String>,
    head_repository: Option<Repository>,
    path: String,
    previous_path: Option<String>,
    status: char,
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
    async fn pull_file_version(
        &self,
        repository: &Repository,
        token: Option<&str>,
        revision: &str,
        path: &str,
        read: FileRead,
    ) -> Result<FileVersionDetails> {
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
        let mut response = checked(response, FILE_UNAVAILABLE)?;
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
        source: &PullFileSource,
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
            let start = source
                .merge_base
                .as_deref()
                .ok_or_else(|| GitHubError::new(FILE_UNAVAILABLE))?;
            Some(
                self.pull_file_version(repository, token, start, source.before_path(), read)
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
    source: PullFileSource,
    read: FileRead,
) -> Result<FileDetails> {
    source.validate()?;
    if !checkout.as_os_str().is_empty() && (source.merge_base.is_some() || source.status == 'A') {
        if !source.repository.public {
            github
                .review_session(source.account_id, &source.repository)
                .await?;
        }
        let local = source.clone();
        let details = tauri::async_runtime::spawn_blocking(move || {
            let comparison = app.state::<Application>().prepare_pull_comparison(
                &checkout,
                &local.repository.full_name,
                [&local.revision.base, &local.revision.head],
                local.merge_base.as_deref(),
                PullRead::File {
                    status: local.status,
                },
            )?;
            comparison.file_versions(
                &local.path,
                local.previous_path.as_deref(),
                local.status,
                read,
            )
        })
        .await;
        if let Ok(Ok(details)) = details {
            return Ok(details);
        }
    }
    github.remote_file_details(&source, read).await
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
