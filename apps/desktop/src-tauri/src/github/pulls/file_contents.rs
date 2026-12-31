use super::{API, GitHub, GitHubError, Repository, Result, Revision, checked, commit_id, send};
use crate::image_viewer::{ImageViewers, show_image_viewer};
use diffest_core::{Application, FileDetails, FileRead, FileVersionDetails, PullRead};
use reqwest::{Url, header::LOCATION};
use serde::Deserialize;
use serde_json::Value;
use std::path::PathBuf;
use tauri::{Manager, State, Webview, WebviewWindow};

const FILE_UNAVAILABLE: &str = "Diff unavailable from GitHub";

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullFileSource {
    account_id: Option<u64>,
    page_resource: Option<tauri::ResourceId>,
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
            || !matches!(self.status, 'A' | 'D' | 'M' | 'R' | 'C' | 'T')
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

#[derive(Clone, Copy)]
pub(super) enum Download<'a> {
    Blob(&'a str),
    Path { revision: &'a str, path: &'a str },
}

impl GitHub {
    async fn file_response(
        &self,
        repository: &Repository,
        token: Option<&str>,
        version: Download<'_>,
    ) -> Result<reqwest::Response> {
        let root = format!("{API}/repos/{}", repository.full_name);
        let unavailable = |_| GitHubError::new(FILE_UNAVAILABLE);
        let url = match version {
            // The Contents endpoint can follow symlinks. When we know the
            // object ID, request exactly the bytes stored in the tree.
            Download::Blob(id) if commit_id(id) => {
                Url::parse(&format!("{root}/git/blobs/{id}")).map_err(unavailable)?
            }
            Download::Path { revision, path } if commit_id(revision) && valid_path(path) => {
                let mut url = Url::parse(&format!("{root}/contents")).map_err(unavailable)?;
                url.path_segments_mut()
                    .map_err(|_| GitHubError::new(FILE_UNAVAILABLE))?
                    .extend(path.split('/'));
                url.query_pairs_mut().append_pair("ref", revision);
                url
            }
            _ => return Err(GitHubError::new(FILE_UNAVAILABLE)),
        };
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
        version: Download<'_>,
        destination: PathBuf,
        remaining: &mut u64,
    ) -> Result<()> {
        use std::io::Write;
        if *remaining == 0 {
            return Err(GitHubError::new(FILE_UNAVAILABLE));
        }
        let mut response = self.file_response(repository, token, version).await?;
        if response
            .content_length()
            .is_some_and(|size| size > *remaining)
        {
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
            .file_response(repository, token, Download::Path { revision, path })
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
    webview: Webview,
    checkout: PathBuf,
    source: PullFileSource,
    read: FileRead,
) -> Result<FileDetails> {
    source.validate()?;
    let checkout = (!checkout.as_os_str().is_empty()).then_some(checkout);
    if (source.page_resource.is_some() || checkout.is_some())
        && (source.merge_base.is_some() || source.status == 'A')
    {
        if !source.repository.public {
            github
                .review_session(source.account_id, &source.repository)
                .await?;
        }
        let resource = source
            .page_resource
            .and_then(|id| webview.resources_table().get::<super::PullPages>(id).ok())
            .filter(|pages| {
                pages.repository_id == source.repository.id
                    && pages.private_account
                        == source.account_id.filter(|_| !source.repository.public)
            });
        let local = source.clone();
        let details = tauri::async_runtime::spawn_blocking(move || {
            if let Some(comparison) = resource
                .as_ref()
                .and_then(|pages| pages.comparison.as_ref())
                && comparison.matches(
                    checkout.as_deref(),
                    &local.repository.full_name,
                    local.merge_base.as_deref(),
                    &local.revision.head,
                )
            {
                return comparison.file_versions(
                    &local.path,
                    local.previous_path.as_deref(),
                    local.status,
                    read,
                );
            }
            let comparison = webview.state::<Application>().prepare_pull_comparison(
                checkout.as_deref().ok_or(FILE_UNAVAILABLE)?,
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
    webview: Webview,
    checkout: PathBuf,
    source: PullFileSource,
    text: bool,
) -> Result<FileDetails> {
    let read = if text {
        FileRead::DiffText
    } else {
        FileRead::Preview
    };
    file_details(&github, webview, checkout, source, read).await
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
        window.as_ref().clone(),
        checkout,
        source,
        FileRead::Preview,
    )
    .await
    .map_err(|error| error.message.to_owned())?;
    show_image_viewer(&window, &viewers, details, options)
}
