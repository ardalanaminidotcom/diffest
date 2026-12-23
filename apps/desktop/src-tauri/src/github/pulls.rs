use super::{
    ACCESS_ERROR, API, Credentials, GitHub, GitHubError, PAGE_SIZE, Repository, Result,
    UNEXPECTED_RESPONSE, checked, decode, is_public_repository, paged, send,
};
use diffest_core::{Application, PatchPage, PatchPages, PatchStore, PullFilePair};
use reqwest::{
    RequestBuilder,
    header::{ACCEPT, HeaderMap, HeaderValue, LINK},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use tauri::{AppHandle, Manager, State};

pub mod file_contents;

const PR_MISSING: &str =
    "GitHub could not open this pull request. Check the PR number and your GitHub access.";
const VIEWED_FORBIDDEN: &str = "GitHub did not allow viewed marks to sync for this repository.";
const ORGANIZATION_APPROVAL_REQUIRED: &str = "organization_approval_required";
const REVISION_CHANGED: &str =
    "The pull request changed while its files were loading. Refresh to open the latest revision.";
const MAX_PULL_FILES: usize = 3_000;
// Share the automatic recovery budget across all downloaded versions and
// generated patches. A reviewer can request the rest for the pinned revision.
const AUTOMATIC_RECOVERY_BYTES: u64 = 16 * 1024 * 1024;
const PULL_PAGE_SIZE: usize = 25;
const SEARCH_PAGES: usize = 1_000 / PULL_PAGE_SIZE;
const WRITE_BATCH_SIZE: usize = 20;

fn viewed_unavailable() -> GitHubError {
    GitHubError {
        kind: "viewed_unavailable",
        message: VIEWED_FORBIDDEN,
    }
}

#[derive(Deserialize, Serialize)]
pub struct PullSummary {
    number: u32,
    title: String,
    #[serde(default)]
    draft: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullCatalog {
    pulls: Vec<PullSummary>,
    requested: Option<Vec<u32>>,
    next_page: Option<usize>,
    next_requested_page: Option<usize>,
}

#[derive(Deserialize)]
struct SearchPulls {
    items: Vec<PullSummary>,
}

#[derive(Deserialize)]
struct Branch {
    sha: String,
    #[serde(rename = "ref")]
    name: String,
    label: Option<String>,
    repo: Option<PullRepository>,
}

#[derive(Deserialize)]
struct PullRepository {
    id: u64,
    private: bool,
    visibility: Option<String>,
    full_name: Option<String>,
}

#[derive(Deserialize)]
struct Author {
    login: String,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct Pull {
    #[serde(flatten)]
    summary: PullSummary,
    node_id: String,
    body: Option<String>,
    body_html: Option<String>,
    user: Option<Author>,
    #[serde(default)]
    requested_reviewers: Vec<Author>,
    base: Branch,
    head: Branch,
    state: String,
    merged: bool,
    changed_files: usize,
    additions: u32,
    deletions: u32,
}

impl Pull {
    fn revision(&self) -> Revision {
        Revision {
            base: self.base.sha.clone(),
            head: self.head.sha.clone(),
        }
    }

    fn into_overview(self) -> PullOverview {
        let author = self.user.unwrap_or_else(|| Author {
            login: "ghost".into(),
            avatar_url: None,
        });
        PullOverview {
            summary: self.summary,
            description: self.body,
            description_html: self.body_html,
            author: author.login,
            author_avatar_url: author.avatar_url,
            base_branch: self.base.name,
            head_branch: self.head.label.unwrap_or(self.head.name),
            state: if self.merged {
                "merged".to_owned()
            } else {
                self.state
            },
            changed_files: self.changed_files,
            additions: self.additions,
            deletions: self.deletions,
        }
    }
}

#[derive(Deserialize)]
struct PullFile {
    filename: String,
    previous_filename: Option<String>,
    status: String,
    patch: Option<String>,
    additions: u32,
    deletions: u32,
    contents_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChangedFile {
    path: String,
    previous_path: Option<String>,
    status: char,
    patch: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pages: Option<PatchPages>,
    additions: usize,
    deletions: usize,
}

impl From<PullFile> for ChangedFile {
    fn from(file: PullFile) -> Self {
        let status = match file.status.as_str() {
            "added" => 'A',
            "removed" => 'D',
            "renamed" => 'R',
            "copied" => 'C',
            _ => 'M',
        };
        Self {
            path: file.filename,
            previous_path: file.previous_filename,
            status,
            patch: file.patch.unwrap_or_default(),
            pages: None,
            additions: file.additions as usize,
            deletions: file.deletions as usize,
        }
    }
}

#[derive(Clone, Deserialize, PartialEq, Eq, Serialize)]
pub struct Revision {
    base: String,
    head: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewedState {
    revision: Revision,
    viewed: Option<Vec<String>>,
    session_expired: bool,
    revision_checked: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    #[serde(flatten)]
    overview: PullOverview,
    #[serde(flatten)]
    viewed: ViewedState,
    id: String,
    files: Vec<ChangedFile>,
    #[serde(skip_serializing_if = "Option::is_none")]
    page_resource: Option<tauri::ResourceId>,
    sync_error: Option<GitHubError>,
    merge_base: Option<String>,
    head_repository: Option<Repository>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PullOverview {
    #[serde(flatten)]
    summary: PullSummary,
    description: Option<String>,
    description_html: Option<String>,
    author: String,
    author_avatar_url: Option<String>,
    base_branch: String,
    head_branch: String,
    state: String,
    changed_files: usize,
    additions: u32,
    deletions: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullUpdate {
    #[serde(flatten)]
    viewed: ViewedState,
    overview: Option<PullOverview>,
    sync_error: Option<GitHubError>,
}

#[derive(Deserialize)]
struct GraphQl {
    data: Option<Value>,
    #[serde(default)]
    errors: Vec<Value>,
}

impl GraphQl {
    fn into_data<T: DeserializeOwned>(self) -> Result<T> {
        // GitHub can report a forbidden mutation alongside a null result for that field.
        if self.errors.iter().any(|error| {
            error["type"] == "FORBIDDEN"
                && error["message"].as_str().is_some_and(|message| {
                    message.contains("has enabled OAuth App access restrictions")
                })
        }) {
            return Err(GitHubError {
                kind: ORGANIZATION_APPROVAL_REQUIRED,
                message: "GitHub requires organization approval for the Diffest OAuth app.",
            });
        }
        let data = self
            .data
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| GitHubError::new(UNEXPECTED_RESPONSE))?;
        if !self.errors.is_empty() {
            return Err(viewed_unavailable());
        }
        data.ok_or_else(viewed_unavailable)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageInfo {
    has_next_page: bool,
    end_cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ViewedFile {
    path: String,
    viewer_viewed_state: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FilePage {
    nodes: Vec<Option<ViewedFile>>,
    page_info: PageInfo,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ViewedPull {
    base_ref_oid: String,
    head_ref_oid: String,
    repository: ViewedRepository,
    files: Option<FilePage>,
}

#[derive(Deserialize)]
struct ViewedRepository {
    visibility: String,
}

#[derive(Deserialize)]
struct ViewedPage {
    node: Option<ViewedPull>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ViewedMutation {
    pull_request: Option<Revision>,
}

struct ViewedSnapshot {
    revision: Revision,
    files: Vec<ViewedFile>,
}

impl ViewedSnapshot {
    fn into_state(self) -> ViewedState {
        ViewedState {
            revision: self.revision,
            session_expired: false,
            revision_checked: true,
            viewed: Some(
                self.files
                    .into_iter()
                    .filter(|file| file.viewer_viewed_state == "VIEWED")
                    .map(|file| file.path)
                    .collect(),
            ),
        }
    }
}

impl GitHub {
    async fn review_session(
        &self,
        account_id: Option<u64>,
        repository: &Repository,
    ) -> Result<(Option<Credentials>, bool)> {
        repository.validate()?;
        match account_id {
            Some(id) => match self.session(id).await {
                Ok(session) if repository.public || session.account.private_repositories => {
                    Ok((Some(session), false))
                }
                Ok(_) => Err(GitHubError::private_access_required()),
                Err(error) if repository.public => Ok((None, error.kind == "session_expired")),
                Err(error) => Err(error),
            },
            None if repository.public => Ok((None, false)),
            None => Err(GitHubError::private_access_required()),
        }
    }

    async fn graphql<T: DeserializeOwned>(
        &self,
        token: &str,
        query: &str,
        variables: Value,
    ) -> Result<T> {
        let result: GraphQl = self
            .json(
                self.api_request(self.client.post(format!("{API}/graphql")), token)
                    .json(&json!({ "query": query, "variables": variables })),
                VIEWED_FORBIDDEN,
            )
            .await
            .map_err(|error| {
                if error.kind == "resource_inaccessible" {
                    viewed_unavailable()
                } else {
                    error
                }
            })?;
        result.into_data()
    }

    async fn catalog_page<T: DeserializeOwned>(
        &self,
        request: RequestBuilder,
        page: usize,
    ) -> Result<(T, Option<usize>)> {
        let response = checked(
            send(request.query(&[("per_page", PULL_PAGE_SIZE), ("page", page)])).await?,
            ACCESS_ERROR,
        )?;
        let next = response
            .headers()
            .get(LINK)
            .and_then(|value| value.to_str().ok())
            .filter(|links| {
                links.split(',').any(|link| {
                    link.split(';')
                        .skip(1)
                        .any(|part| part.trim() == r#"rel="next""#)
                })
            })
            .and_then(|_| page.checked_add(1));
        Ok((decode(response).await?, next))
    }

    async fn search_pulls(
        &self,
        token: Option<&str>,
        qualifier: &str,
        repository: &Repository,
        query: &str,
        page: usize,
    ) -> Result<(Vec<PullSummary>, Option<usize>)> {
        if page > SEARCH_PAGES {
            return Ok((Vec::new(), None));
        }
        let query = format!(
            "repo:{} is:pr is:open {qualifier} {query}",
            repository.full_name
        );
        let (result, next): (SearchPulls, _) = self
            .catalog_page(
                self.rest_get("/search/issues", token)
                    .query(&[("q", query)]),
                page,
            )
            .await?;
        Ok((result.items, next.filter(|page| *page <= SEARCH_PAGES)))
    }

    async fn pull_catalog(
        &self,
        session: Option<&Credentials>,
        repository: &Repository,
        page: Option<usize>,
        requested_page: Option<usize>,
        query: &str,
    ) -> Result<PullCatalog> {
        let token = session.map(|session| session.access_token.as_str());
        match token {
            Some(token) => self.verify_repository(token, repository).await?,
            None => self.verify_public_repository(repository).await?,
        }

        let number = query.trim_start_matches('#').parse::<u32>().ok();
        let title_query = if query.is_empty() {
            String::new()
        } else {
            // Keep user text in a quoted phrase so it cannot change the repository qualifier.
            format!(r#"in:title "{}""#, query.replace(['"', '\\'], " "))
        };
        if let (Some(1), Some(number)) = (page, number) {
            let pull = match self.pull(token, repository, number, false).await {
                Ok(pull) if pull.state == "open" => Some(pull),
                Ok(_) => None,
                Err(error) if error.kind == "resource_inaccessible" => None,
                Err(error) => return Err(error),
            };
            let requested = session.map(|session| {
                pull.iter()
                    .filter(|pull| {
                        pull.requested_reviewers.iter().any(|reviewer| {
                            reviewer.login.eq_ignore_ascii_case(&session.account.login)
                        })
                    })
                    .map(|pull| pull.summary.number)
                    .collect()
            });
            return Ok(PullCatalog {
                pulls: pull.into_iter().map(|pull| pull.summary).collect(),
                requested,
                next_page: None,
                next_requested_page: None,
            });
        }
        let (mut pulls, next_page) = match (page, number) {
            (Some(page), None) if query.is_empty() => {
                let path = format!("/repos/{}/pulls", repository.full_name);
                self.catalog_page(
                    self.rest_get(&path, token).query(&[("state", "open")]),
                    page,
                )
                .await?
            }
            (Some(page), None) => {
                self.search_pulls(token, "", repository, &title_query, page)
                    .await?
            }
            _ => (Vec::new(), None),
        };
        let (requested, next_requested_page) = match (session, requested_page, number) {
            (Some(session), Some(page), None) => {
                let qualifier = format!("review-requested:{}", session.account.login);
                match self
                    .search_pulls(token, &qualifier, repository, &title_query, page)
                    .await
                {
                    Ok((matches, next)) => {
                        let ids: HashSet<_> = matches.iter().map(|pull| pull.number).collect();
                        pulls.retain(|pull| !ids.contains(&pull.number));
                        pulls.extend(matches);
                        (Some(ids.into_iter().collect()), next)
                    }
                    Err(error) if error.kind == "session_expired" && !repository.public => {
                        return Err(error);
                    }
                    Err(_) => (None, None),
                }
            }
            (Some(_), _, None) => (Some(Vec::new()), None),
            _ => (None, None),
        };
        Ok(PullCatalog {
            pulls,
            requested,
            next_page,
            next_requested_page,
        })
    }

    async fn pull(
        &self,
        token: Option<&str>,
        repository: &Repository,
        number: u32,
        rendered_description: bool,
    ) -> Result<Pull> {
        let path = format!("/repos/{}/pulls/{number}", repository.full_name);
        let mut request = self.rest_get(&path, token);
        if rendered_description {
            request = request.headers(HeaderMap::from_iter([(
                ACCEPT,
                HeaderValue::from_static("application/vnd.github.full+json"),
            )]));
        }
        let pull: Pull = self.json(request, PR_MISSING).await?;
        if pull.base.repo.as_ref().is_none_or(|base| {
            base.id != repository.id
                || (repository.public
                    && !is_public_repository(base.private, base.visibility.as_deref()))
        }) {
            return Err(GitHubError::new(PR_MISSING));
        }
        Ok(pull)
    }

    async fn read_pull<'token>(
        &self,
        token: Option<&'token str>,
        repository: &Repository,
        number: u32,
        rendered_description: bool,
        session_expired: &mut bool,
    ) -> Result<(Pull, Option<&'token str>)> {
        match self
            .pull(token, repository, number, rendered_description)
            .await
        {
            Err(error)
                if repository.public
                    && token.is_some()
                    && matches!(error.kind, "session_expired" | "resource_inaccessible") =>
            {
                *session_expired |= error.kind == "session_expired";
                Ok((
                    self.pull(None, repository, number, rendered_description)
                        .await?,
                    None,
                ))
            }
            result => result.map(|pull| (pull, token)),
        }
    }

    async fn pull_files(
        &self,
        token: Option<&str>,
        repository: &Repository,
        pull: &Pull,
        store: &mut PatchStore,
    ) -> Result<Vec<ChangedFile>> {
        let path = format!(
            "/repos/{}/pulls/{}/files",
            repository.full_name, pull.summary.number
        );
        let mut seen = HashSet::new();
        let mut files = Vec::new();
        for page in 1..=pull.changed_files.min(MAX_PULL_FILES).div_ceil(PAGE_SIZE) {
            let list: Vec<PullFile> = self
                .json(paged(self.rest_get(&path, token), page), PR_MISSING)
                .await?;
            let count = list.len();
            // GitHub references the head for existing files and the comparison base for deletions.
            if list.iter().any(|file| {
                file.status != "removed"
                    && file.contents_url.rsplit_once("?ref=").map(|(_, sha)| sha)
                        != Some(pull.head.sha.as_str())
            }) {
                return Err(GitHubError::new(REVISION_CHANGED));
            }
            for file in list {
                if seen.insert(file.filename.clone()) {
                    let mut file = ChangedFile::from(file);
                    (file.patch, file.pages) = store
                        .index(file.patch.as_bytes())
                        .map_err(|_| GitHubError::new("Could not cache the pull request diff."))?;
                    files.push(file);
                }
            }
            if count < PAGE_SIZE {
                break;
            }
        }
        Ok(files)
    }

    async fn missing_patch(
        &self,
        repository: &Repository,
        token: Option<&str>,
        base: Option<&str>,
        head: &str,
        fork: Option<&Repository>,
        file: &ChangedFile,
        remaining: &mut u64,
    ) -> Result<PullFilePair> {
        let pair = PullFilePair::new().map_err(|_| GitHubError::new(PR_MISSING))?;
        if file.status != 'A' {
            let start = base.ok_or_else(|| GitHubError::new(PR_MISSING))?;
            let path = file.previous_path.as_deref().unwrap_or(&file.path);
            self.download_version(repository, token, start, path, pair.before(), remaining)
                .await?;
        }
        if file.status != 'D' {
            if let Err(error) = self
                .download_version(repository, token, head, &file.path, pair.after(), remaining)
                .await
            {
                let Some(fork) = fork.filter(|fork| *remaining > 0 && (!repository.public || fork.public)) else {
                    return Err(error);
                };
                fork.validate()?;
                if let Some(token) = token {
                    self.verify_repository(token, fork).await?;
                }
                self.download_version(fork, token, head, &file.path, pair.after(), remaining)
                    .await?;
            }
        }
        Ok(pair)
    }

    async fn viewed_snapshot(
        &self,
        token: &str,
        pull_id: &str,
        public: bool,
        expected: &Revision,
    ) -> Result<ViewedSnapshot> {
        // The REST pull lookup verifies the repository identity. Address the same pull by node ID.
        let query = "query Viewed($id: ID!, $after: String) {
            node(id: $id) {
                ... on PullRequest {
                    baseRefOid headRefOid
                    repository { visibility }
                    files(first: 100, after: $after) {
                        nodes { path viewerViewedState }
                        pageInfo { hasNextPage endCursor }
                    }
                }
            }
        }";
        let mut after = None;
        let mut files = Vec::new();
        for _ in 0..MAX_PULL_FILES.div_ceil(PAGE_SIZE) {
            let data: ViewedPage = self
                .graphql(token, query, json!({ "id": pull_id, "after": after }))
                .await?;
            let pull = data
                .node
                .filter(|pull| !public || pull.repository.visibility == "PUBLIC")
                .ok_or_else(viewed_unavailable)?;
            let revision = Revision {
                base: pull.base_ref_oid,
                head: pull.head_ref_oid,
            };
            if revision != *expected {
                return Ok(ViewedSnapshot {
                    revision,
                    files: Vec::new(),
                });
            }
            let page = pull.files.ok_or_else(viewed_unavailable)?;
            files.extend(page.nodes.into_iter().flatten());
            if !page.page_info.has_next_page || files.len() >= MAX_PULL_FILES {
                return Ok(ViewedSnapshot { revision, files });
            }
            after = page.page_info.end_cursor;
            if after.is_none() {
                break;
            }
        }
        Err(GitHubError::new(
            "GitHub could not finish loading viewed files. Try again.",
        ))
    }

    async fn set_viewed_batch(
        &self,
        token: &str,
        id: &str,
        batch: &[&str],
        viewed: bool,
        expected: &Revision,
    ) -> Result<Option<Revision>> {
        let mutation = if viewed {
            "markFileAsViewed"
        } else {
            "unmarkFileAsViewed"
        };
        let mut params = String::from("$id: ID!");
        let mut fields = String::new();
        let mut variables = serde_json::Map::from_iter([("id".to_owned(), json!(id))]);
        for (index, path) in batch.iter().enumerate() {
            use std::fmt::Write as _;
            let _ = write!(params, ", $path{index}: String!");
            let _ = write!(
                fields,
                "file{index}: {mutation}(input: {{ pullRequestId: $id, path: $path{index} }}) {{ pullRequest {{ base: baseRefOid head: headRefOid }} }} "
            );
            variables.insert(format!("path{index}"), json!(path));
        }
        let query = format!("mutation SetViewed({params}) {{ {fields} }}");
        let updates: HashMap<String, ViewedMutation> = self
            .graphql(token, &query, Value::Object(variables))
            .await?;
        if updates.len() != batch.len()
            || updates.values().any(|update| update.pull_request.is_none())
        {
            return Err(viewed_unavailable());
        }
        Ok(updates
            .into_values()
            .filter_map(|update| update.pull_request)
            .find(|revision| revision != expected))
    }
}

#[tauri::command]
pub async fn github_pulls(
    github: State<'_, GitHub>,
    account_id: Option<u64>,
    repository: Repository,
    page: Option<usize>,
    requested_page: Option<usize>,
    query: Option<String>,
) -> Result<PullCatalog> {
    let (session, _) = github.review_session(account_id, &repository).await?;
    let query: String = query
        .as_deref()
        .unwrap_or_default()
        .trim()
        .chars()
        .take(200)
        .collect();
    match github
        .pull_catalog(session.as_ref(), &repository, page, requested_page, &query)
        .await
    {
        Err(error)
            if repository.public
                && session.is_some()
                && matches!(error.kind, "repository_access" | "session_expired") =>
        {
            github
                .pull_catalog(None, &repository, page, None, &query)
                .await
        }
        result => result,
    }
}

impl ChangedFile {
    fn missing(&self) -> bool {
        let (added, removed) = counts(&self.patch, self.pages.as_ref());
        added < self.additions || removed < self.deletions
    }
}

fn counts(patch: &str, pages: Option<&PatchPages>) -> (usize, usize) {
    if let Some(pages) = pages {
        return (pages.added, pages.removed);
    }
    let mut added = 0;
    let mut removed = 0;
    for line in patch.lines().skip_while(|line| !line.starts_with("@@ ")) {
        added += usize::from(line.starts_with('+'));
        removed += usize::from(line.starts_with('-'));
    }
    (added, removed)
}

impl From<diffest_core::ChangedFile> for ChangedFile {
    fn from(file: diffest_core::ChangedFile) -> Self {
        let (additions, deletions) = counts(&file.patch, file.pages.as_ref());
        Self {
            path: file.path,
            previous_path: file.previous_path,
            status: file.status,
            patch: file.patch,
            pages: file.pages,
            additions,
            deletions,
        }
    }
}

// An older request may finish after a newer selection. Keep the two page
// stores independent until the webview releases the response it discarded.
pub(crate) struct PullPages(HashMap<String, PatchPages>);
impl tauri::Resource for PullPages {}

impl PullPages {
    pub(crate) fn read(&self, key: &str, page: usize) -> std::result::Result<PatchPage, String> {
        self.0.get(key).ok_or("Unknown patch")?.read(page)
    }
}

// Existing offline snapshots are limited by localStorage. Only copy pages
// that could fit there. Larger reviews keep the usual pinned revision pair.
#[tauri::command]
pub async fn github_snapshot_pages(
    webview: tauri::Webview,
    resource: tauri::ResourceId,
) -> Option<HashMap<String, Vec<PatchPage>>> {
    let source = webview.resources_table().get::<PullPages>(resource).ok()?;
    let mut remaining = 1_000_000_usize;
    let mut snapshot = HashMap::new();
    for (key, pages) in &source.0 {
        let mut data = Vec::new();
        for index in 0..pages.rows.len() {
            let page = pages.read(index).ok()?;
            remaining = remaining.checked_sub(page.text.encode_utf16().count())?;
            data.push(page);
        }
        snapshot.insert(key.clone(), data);
    }
    Some(snapshot)
}

#[tauri::command]
pub async fn github_open_pull(
    webview: tauri::Webview,
    handle: AppHandle,
    checkout: Option<std::path::PathBuf>,
    github: State<'_, GitHub>,
    account_id: Option<u64>,
    repository: Repository,
    number: u32,
    load_missing: Option<Revision>,
) -> Result<Review> {
    let (session, mut session_expired) = github.review_session(account_id, &repository).await?;
    let token = session
        .as_ref()
        .map(|session| session.access_token.as_str());
    let (pull, read_token) = github
        .read_pull(token, &repository, number, false, &mut session_expired)
        .await?;
    let revision = pull.revision();
    if load_missing.as_ref().is_some_and(|pinned| pinned != &revision) {
        return Err(GitHubError::new(REVISION_CHANGED));
    }
    let mut store = PatchStore::default();
    let mut files = github
        .pull_files(read_token, &repository, &pull, &mut store)
        .await?;
    // The files endpoint follows the live PR. Check both SHAs again before displaying its patch.
    let mut sync_error = None;
    let viewed = if let Some(token) = token.filter(|_| !session_expired) {
        match github
            .viewed_snapshot(token, &pull.node_id, repository.public, &revision)
            .await
        {
            Ok(snapshot) if snapshot.revision != revision => {
                return Err(GitHubError::new(REVISION_CHANGED));
            }
            Ok(snapshot) => snapshot.into_state().viewed,
            Err(error) if error.kind == ORGANIZATION_APPROVAL_REQUIRED => {
                sync_error = Some(error);
                None
            }
            Err(error) if error.kind == "viewed_unavailable" || repository.public => {
                session_expired |= error.kind == "session_expired";
                None
            }
            Err(error) => return Err(error),
        }
    } else {
        None
    };
    let current = github.pull(read_token, &repository, number, true).await?;
    if current.node_id != pull.node_id
        || current.revision() != revision
        || current.changed_files != pull.changed_files
    {
        return Err(GitHubError::new(REVISION_CHANGED));
    }
    let head_repository = current.head.repo.as_ref().and_then(|head| {
        let public = is_public_repository(head.private, head.visibility.as_deref());
        (head.id != repository.id && (!repository.public || public))
            .then(|| Repository {
                id: head.id,
                full_name: head.full_name.clone().unwrap_or_default(),
                public,
            })
            .filter(|head| head.validate().is_ok())
    });
    let merge_base = github
        .comparison_base(&repository, &revision, read_token)
        .await
        .ok();
    // The files endpoint can omit entire paths as well as individual hunks.
    // Git cannot bound a fetch by bytes. Only fetch on an explicit request for this revision.
    if load_missing.is_some()
        && (files.len() < current.changed_files || files.iter().any(ChangedFile::missing))
        && let Some(checkout) = checkout.filter(|path| !path.as_os_str().is_empty())
    {
        let app = handle.clone();
        let name = repository.full_name.clone();
        let pinned = revision.clone();
        let base = merge_base.clone();
        let local = tauri::async_runtime::spawn_blocking(move || {
            let app = app.state::<Application>();
            app.compare_pull_files(
                &checkout,
                &name,
                number,
                [&pinned.base, &pinned.head],
                base.as_deref(),
            )
        })
        .await;
        if let Ok(Ok(diff)) = local {
            let paths: HashMap<_, _> = files
                .iter()
                .enumerate()
                .map(|(index, file)| (file.path.clone(), index))
                .collect();
            for local in diff {
                let Some(&index) = paths.get(&local.path) else {
                    files.push(local.into());
                    continue;
                };
                let file = &mut files[index];
                if file.missing() {
                    let replacement = ChangedFile::from(local);
                    if (replacement.additions, replacement.deletions)
                        == (file.additions, file.deletions)
                    {
                        *file = replacement;
                    }
                }
            }
        }
    }
    // Leave room for smaller files if one automatic reconstruction is too large.
    let (mut remaining, per_file) = if load_missing.is_some() {
        (u64::MAX, u64::MAX)
    } else {
        (AUTOMATIC_RECOVERY_BYTES, AUTOMATIC_RECOVERY_BYTES / 2)
    };
    for file in files.iter_mut().filter(|file| file.missing()) {
        if remaining == 0 {
            break;
        }
        let allowance = remaining.min(per_file);
        let mut available = allowance;
        if let Ok(pair) = github
            .missing_patch(
                &repository,
                read_token,
                merge_base.as_deref(),
                &revision.head,
                head_repository.as_ref(),
                file,
                &mut available,
            )
            .await
            && let Ok((text, pages)) = store.compare_pair(&pair, &mut available)
        {
            let totals = counts(&text, pages.as_ref());
            if totals == (file.additions, file.deletions) {
                file.patch = text;
                file.pages = pages;
            }
        }
        remaining -= allowance - available;
    }
    let pages: HashMap<_, _> = files
        .iter()
        .filter_map(|file| file.pages.as_ref())
        .map(|pages| (pages.key.clone(), pages.clone()))
        .collect();
    let page_resource =
        (!pages.is_empty()).then(|| webview.resources_table().add(PullPages(pages)));
    Ok(Review {
        page_resource,
        id: current.node_id.clone(),
        overview: current.into_overview(),
        viewed: ViewedState {
            revision,
            viewed,
            session_expired,
            revision_checked: true,
        },
        files,
        sync_error,
        merge_base,
        head_repository,
    })
}

#[tauri::command]
pub async fn github_viewed(
    github: State<'_, GitHub>,
    account_id: Option<u64>,
    repository: Repository,
    number: u32,
    revision: Revision,
    check_public: Option<bool>,
) -> Result<PullUpdate> {
    let (session, mut session_expired) = github.review_session(account_id, &repository).await?;
    let token = session
        .as_ref()
        .map(|session| session.access_token.as_str());
    let revision_checked = token.is_some() || check_public == Some(true);
    if !revision_checked {
        return Ok(PullUpdate {
            overview: None,
            sync_error: None,
            viewed: ViewedState {
                revision,
                viewed: None,
                session_expired,
                revision_checked,
            },
        });
    }

    let (current, read_token) = github
        .read_pull(token, &repository, number, true, &mut session_expired)
        .await?;
    let current_revision = current.revision();
    let mut viewed = ViewedState {
        revision: current_revision.clone(),
        viewed: None,
        session_expired,
        revision_checked,
    };
    let mut sync_error = None;
    if let Some(token) = read_token.filter(|_| current_revision == revision) {
        match github
            .viewed_snapshot(token, &current.node_id, repository.public, &revision)
            .await
        {
            Ok(snapshot) => viewed = snapshot.into_state(),
            Err(error) if error.kind == "viewed_unavailable" => {}
            Err(error) if error.kind == "session_expired" => {
                viewed.session_expired = true;
            }
            Err(error) => sync_error = Some(error),
        }
    }
    Ok(PullUpdate {
        overview: Some(current.into_overview()),
        sync_error,
        viewed,
    })
}

#[tauri::command]
pub async fn github_set_viewed(
    github: State<'_, GitHub>,
    account_id: u64,
    repository: Repository,
    number: u32,
    revision: Revision,
    paths: Vec<String>,
    viewed: bool,
) -> Result<ViewedState> {
    let (session, account_epoch) = {
        let auth = github.auth.lock().await;
        let session = github
            .current_credentials(Some(account_id))
            .await?
            .ok_or_else(GitHubError::expired)?;
        (session, auth.account_epoch)
    };
    let token = &session.access_token;
    repository.validate()?;
    if !repository.public && !session.account.private_repositories {
        return Err(GitHubError::private_access_required());
    }
    let pull = github
        .pull(Some(token), &repository, number, false)
        .await
        .map_err(|error| {
            if repository.public && error.kind == "resource_inaccessible" {
                viewed_unavailable()
            } else {
                error
            }
        })?;
    if pull.revision() != revision {
        return Ok(ViewedState {
            revision: pull.revision(),
            viewed: None,
            session_expired: false,
            revision_checked: true,
        });
    }
    let snapshot = github
        .viewed_snapshot(token, &pull.node_id, repository.public, &revision)
        .await?;
    if snapshot.revision != revision {
        return Ok(snapshot.into_state());
    }

    let path_set: HashSet<&str> = paths.iter().map(String::as_str).collect();
    let mut changes = Vec::new();
    let mut matched = 0;
    for file in &snapshot.files {
        if path_set.contains(file.path.as_str()) {
            matched += 1;
            if (file.viewer_viewed_state == "VIEWED") != viewed {
                changes.push(file.path.clone());
            }
        }
    }
    if matched != path_set.len() {
        return Err(GitHubError::new(
            "GitHub could not find a file in this revision. Refresh the pull request and try again.",
        ));
    }

    let changes: Vec<&str> = changes.iter().map(String::as_str).collect();
    if changes.is_empty() {
        return Ok(snapshot.into_state());
    }
    for batch in changes.chunks(WRITE_BATCH_SIZE) {
        // A switch can cancel remaining batches without changing the actor of an in-flight write.
        let auth = github.auth.lock().await;
        if auth.account_epoch != account_epoch {
            return Err(GitHubError::new("The active GitHub account changed."));
        }
        if let Some(revision) = github
            .set_viewed_batch(token, &pull.node_id, batch, viewed, &revision)
            .await?
        {
            return Ok(ViewedState {
                revision,
                viewed: None,
                session_expired: false,
                revision_checked: true,
            });
        }
    }
    Ok(github
        .viewed_snapshot(token, &pull.node_id, repository.public, &revision)
        .await?
        .into_state())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_organization_approval_error_when_viewed_mutation_result_is_null() {
        let response = serde_json::from_str::<GraphQl>(
            r#"{
                "data":{"file0":null},
                "errors":[{
                    "type":"FORBIDDEN",
                    "path":["file0"],
                    "message":"Although you appear to have the correct authorization credentials, the `ardalanaminidotcom` organization has enabled OAuth App access restrictions, meaning that data access to third-parties is limited."
                }]
            }"#,
        )
        .expect("GitHub GraphQL response");
        let Err(error) = response.into_data::<HashMap<String, ViewedMutation>>() else {
            panic!("expected a GitHub organization approval error");
        };
        assert_eq!(error.kind, "organization_approval_required");
    }
}
