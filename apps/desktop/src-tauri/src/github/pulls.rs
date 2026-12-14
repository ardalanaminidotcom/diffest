use super::{
    ACCESS_ERROR, API, Credentials, GitHub, GitHubError, PAGE_SIZE, PRIVATE_ACCESS_REQUIRED,
    Repository, Result, paged,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use tauri::State;

const PR_MISSING: &str =
    "GitHub could not open this pull request. Check the PR number and your GitHub access.";
const VIEWED_FORBIDDEN: &str = "GitHub did not allow viewed marks to sync for this repository.";
const REVISION_CHANGED: &str =
    "The pull request changed while its files were loading. Refresh to open the latest revision.";
const MAX_PULL_FILES: usize = 3_000;
const SEARCH_PAGES: usize = 10;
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
    draft: bool,
}

#[derive(Serialize)]
pub struct PullCatalog {
    pulls: Vec<PullSummary>,
    requested: Option<HashSet<u32>>,
}

#[derive(Deserialize)]
struct RequestedPull {
    number: u32,
}

#[derive(Deserialize)]
struct RequestedPulls {
    items: Vec<RequestedPull>,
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
}

#[derive(Deserialize)]
struct Author {
    login: String,
}

#[derive(Deserialize)]
struct Pull {
    #[serde(flatten)]
    summary: PullSummary,
    node_id: String,
    body: Option<String>,
    user: Option<Author>,
    base: Branch,
    head: Branch,
    state: String,
    merged: bool,
    changed_files: usize,
    updated_at: String,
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
    additions: u32,
    deletions: u32,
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
            additions: file.additions,
            deletions: file.deletions,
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
    summary: PullSummary,
    #[serde(flatten)]
    viewed: ViewedState,
    id: String,
    description: Option<String>,
    author: String,
    base_branch: String,
    head_branch: String,
    state: String,
    files: Vec<ChangedFile>,
    changed_files: usize,
    additions: u32,
    deletions: u32,
}

#[derive(Deserialize)]
struct GraphQl<T> {
    data: Option<T>,
    #[serde(default)]
    errors: Vec<Value>,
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
    nodes: Vec<ViewedFile>,
    page_info: PageInfo,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ViewedPull {
    id: String,
    base_ref_oid: String,
    head_ref_oid: String,
    files: Option<FilePage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ViewedRepository {
    name_with_owner: String,
    visibility: String,
    pull_request: Option<ViewedPull>,
}

#[derive(Deserialize)]
struct ViewedPage {
    repository: Option<ViewedRepository>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ViewedMutation {
    pull_request: Option<Revision>,
}

struct ViewedSnapshot {
    id: String,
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
                Ok(_) => Err(GitHubError::new(PRIVATE_ACCESS_REQUIRED)),
                Err(error) if repository.public => Ok((None, error.kind == "session_expired")),
                Err(error) => Err(error),
            },
            None if repository.public => Ok((None, false)),
            None => Err(GitHubError::new(PRIVATE_ACCESS_REQUIRED)),
        }
    }

    async fn graphql<T: DeserializeOwned>(
        &self,
        token: &str,
        query: &str,
        variables: Value,
    ) -> Result<T> {
        let result: GraphQl<T> = self
            .json(
                self.api_request(self.client.post(format!("{API}/graphql")), token)
                    .json(&json!({ "query": query, "variables": variables })),
                VIEWED_FORBIDDEN,
            )
            .await
            .map_err(|error| {
                if error.message == VIEWED_FORBIDDEN {
                    viewed_unavailable()
                } else {
                    error
                }
            })?;
        if !result.errors.is_empty() {
            return Err(viewed_unavailable());
        }
        result.data.ok_or_else(viewed_unavailable)
    }

    async fn requested_pulls(
        &self,
        token: &str,
        login: &str,
        repository: &Repository,
    ) -> Result<HashSet<u32>> {
        let query = format!(
            "repo:{} is:pr is:open review-requested:{login}",
            repository.full_name
        );
        let mut numbers = HashSet::new();
        // GitHub Search exposes up to 1,000 results.
        for page in 1..=SEARCH_PAGES {
            let result: RequestedPulls = self
                .json(
                    paged(
                        self.get("/search/issues", token).query(&[("q", &query)]),
                        page,
                    ),
                    ACCESS_ERROR,
                )
                .await?;
            let count = result.items.len();
            numbers.extend(result.items.into_iter().map(|pull| pull.number));
            if count < PAGE_SIZE {
                break;
            }
        }
        Ok(numbers)
    }

    async fn pull_list(
        &self,
        token: Option<&str>,
        repository: &Repository,
    ) -> Result<Vec<PullSummary>> {
        let mut pulls = Vec::new();
        let mut seen = HashSet::new();
        let path = format!("/repos/{}/pulls", repository.full_name);
        for page in 1.. {
            let list: Vec<PullSummary> = self
                .json(
                    paged(
                        self.rest_get(&path, token).query(&[("state", "open")]),
                        page,
                    ),
                    ACCESS_ERROR,
                )
                .await?;
            let count = list.len();
            pulls.extend(list.into_iter().filter(|pull| seen.insert(pull.number)));
            if count < PAGE_SIZE {
                break;
            }
        }
        Ok(pulls)
    }

    async fn pull(
        &self,
        token: Option<&str>,
        repository: &Repository,
        number: u32,
    ) -> Result<Pull> {
        let path = format!("/repos/{}/pulls/{number}", repository.full_name);
        let pull: Pull = self.json(self.rest_get(&path, token), PR_MISSING).await?;
        if pull.base.repo.as_ref().is_none_or(|base| {
            base.id != repository.id
                || (repository.public
                    && (base.private
                        || base
                            .visibility
                            .as_deref()
                            .is_some_and(|value| value != "public")))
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
        session_expired: &mut bool,
    ) -> Result<(Pull, Option<&'token str>)> {
        match self.pull(token, repository, number).await {
            Err(error)
                if repository.public
                    && token.is_some()
                    && (error.kind == "session_expired" || error.message == PR_MISSING) =>
            {
                *session_expired |= error.kind == "session_expired";
                Ok((self.pull(None, repository, number).await?, None))
            }
            result => result.map(|pull| (pull, token)),
        }
    }

    async fn pull_files(
        &self,
        token: Option<&str>,
        repository: &Repository,
        pull: &Pull,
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
            files.extend(
                list.into_iter()
                    .filter(|file| seen.insert(file.filename.clone()))
                    .map(ChangedFile::from),
            );
            if count < PAGE_SIZE {
                break;
            }
        }
        Ok(files)
    }

    async fn viewed_snapshot(
        &self,
        token: &str,
        repository: &Repository,
        number: u32,
        expected: &Revision,
    ) -> Result<ViewedSnapshot> {
        let (owner, name) = repository
            .full_name
            .split_once('/')
            .ok_or_else(|| GitHubError::new(ACCESS_ERROR))?;
        let query = "query Viewed($owner: String!, $name: String!, $number: Int!, $after: String) {
            repository(owner: $owner, name: $name) {
                nameWithOwner visibility
                pullRequest(number: $number) {
                    id baseRefOid headRefOid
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
                .graphql(
                    token,
                    query,
                    json!({
                        "owner": owner, "name": name, "number": number, "after": after,
                    }),
                )
                .await?;
            let pull = data
                .repository
                .filter(|repo| {
                    repo.name_with_owner
                        .eq_ignore_ascii_case(&repository.full_name)
                        && (!repository.public || repo.visibility == "PUBLIC")
                })
                .and_then(|repo| repo.pull_request)
                .ok_or_else(|| GitHubError::new(PR_MISSING))?;
            let revision = Revision {
                base: pull.base_ref_oid,
                head: pull.head_ref_oid,
            };
            if revision != *expected {
                return Ok(ViewedSnapshot {
                    id: pull.id,
                    revision,
                    files: Vec::new(),
                });
            }
            let page = pull.files.ok_or_else(viewed_unavailable)?;
            files.extend(page.nodes);
            if !page.page_info.has_next_page || files.len() >= MAX_PULL_FILES {
                return Ok(ViewedSnapshot {
                    id: pull.id,
                    revision,
                    files,
                });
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
) -> Result<PullCatalog> {
    let (session, _) = github.review_session(account_id, &repository).await?;
    let pulls = match &session {
        Some(session) => {
            let token = &session.access_token;
            let result = match github.verify_repository(token, &repository).await {
                Ok(()) => github.pull_list(Some(token), &repository).await,
                Err(error) => Err(error),
            };
            match result {
                Err(error)
                    if repository.public
                        && matches!(error.kind, "repository_access" | "session_expired") =>
                {
                    github.verify_public_repository(&repository).await?;
                    github.pull_list(None, &repository).await?
                }
                result => result?,
            }
        }
        None => {
            github.verify_public_repository(&repository).await?;
            github.pull_list(None, &repository).await?
        }
    };
    let requested = if let Some(session) = session {
        match github
            .requested_pulls(&session.access_token, &session.account.login, &repository)
            .await
        {
            Ok(numbers) => Some(numbers),
            Err(error) if error.kind == "session_expired" && !repository.public => {
                return Err(error);
            }
            Err(_) => None,
        }
    } else {
        None
    };
    Ok(PullCatalog { pulls, requested })
}

#[tauri::command]
pub async fn github_open_pull(
    github: State<'_, GitHub>,
    account_id: Option<u64>,
    repository: Repository,
    number: u32,
) -> Result<Review> {
    let (session, mut session_expired) = github.review_session(account_id, &repository).await?;
    let token = session
        .as_ref()
        .map(|session| session.access_token.as_str());
    let (pull, read_token) = github
        .read_pull(token, &repository, number, &mut session_expired)
        .await?;
    let revision = pull.revision();
    let files = github.pull_files(read_token, &repository, &pull).await?;
    // The files endpoint follows the live PR. Check both SHAs again before displaying its patch.
    let viewed = if let Some(token) = token.filter(|_| !session_expired) {
        match github
            .viewed_snapshot(token, &repository, number, &revision)
            .await
        {
            Ok(snapshot) if snapshot.id != pull.node_id || snapshot.revision != revision => {
                return Err(GitHubError::new(REVISION_CHANGED));
            }
            Ok(snapshot) => snapshot.into_state().viewed,
            Err(error) if error.kind == "viewed_unavailable" || repository.public => {
                session_expired |= error.kind == "session_expired";
                None
            }
            Err(error) => return Err(error),
        }
    } else {
        None
    };
    let current = github.pull(read_token, &repository, number).await?;
    if current.node_id != pull.node_id
        || current.revision() != revision
        || current.changed_files != pull.changed_files
        || current.updated_at != pull.updated_at
    {
        return Err(GitHubError::new(REVISION_CHANGED));
    }
    let state = if current.merged {
        "merged".to_owned()
    } else {
        current.state
    };
    Ok(Review {
        summary: current.summary,
        viewed: ViewedState {
            revision,
            viewed,
            session_expired,
            revision_checked: true,
        },
        id: current.node_id,
        description: current.body,
        author: current
            .user
            .map_or_else(|| "ghost".to_owned(), |user| user.login),
        base_branch: current.base.name,
        head_branch: current.head.label.unwrap_or(current.head.name),
        state,
        files,
        changed_files: current.changed_files,
        additions: current.additions,
        deletions: current.deletions,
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
) -> Result<ViewedState> {
    let (session, mut session_expired) = github.review_session(account_id, &repository).await?;
    if let Some(session) = &session {
        match github
            .viewed_snapshot(&session.access_token, &repository, number, &revision)
            .await
        {
            Ok(snapshot) => return Ok(snapshot.into_state()),
            Err(error) if error.kind == "viewed_unavailable" => {}
            Err(error) if error.kind == "session_expired" && repository.public => {
                session_expired = true;
            }
            Err(error) => return Err(error),
        }
    }
    let token = session
        .as_ref()
        .filter(|_| !session_expired)
        .map(|session| session.access_token.as_str());
    let revision_checked = token.is_some() || check_public == Some(true);
    let current = if revision_checked {
        github
            .read_pull(token, &repository, number, &mut session_expired)
            .await?
            .0
            .revision()
    } else {
        revision
    };
    Ok(ViewedState {
        revision: current,
        viewed: None,
        session_expired,
        revision_checked,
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
        return Err(GitHubError::new(PRIVATE_ACCESS_REQUIRED));
    }
    github
        .verify_repository(token, &repository)
        .await
        .map_err(|error| {
            if repository.public && error.kind == "repository_access" {
                viewed_unavailable()
            } else {
                error
            }
        })?;
    let snapshot = github
        .viewed_snapshot(token, &repository, number, &revision)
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
            .set_viewed_batch(token, &snapshot.id, batch, viewed, &revision)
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
        .viewed_snapshot(token, &repository, number, &revision)
        .await?
        .into_state())
}
