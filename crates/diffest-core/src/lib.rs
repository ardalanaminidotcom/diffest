pub mod category_settings;
mod commit_history;
mod comparison_reviews;
mod diff_layout;
mod file_details;
mod git;
mod patches;
mod project_icons;
mod project_sources;
mod review_sessions;
mod reviews;
mod settings;
mod worktree_review;

pub use commit_history::CommitHistoryPage;
pub use comparison_reviews::{ComparisonUpdate, ReviewRetention, ReviewSelection};
pub use diff_layout::DiffLayout;
pub use file_details::{FileDetails, FileDetailsSource, FileRead, FileVersionDetails};
pub use patches::{PatchPage, PatchPages, PatchStore, PullFilePair};
pub use project_icons::{IconFile, ProjectIcon, ProjectIcons};
pub use project_sources::{GitHubRemote, GitHubRepository};
pub use review_sessions::{ReviewSession, ReviewTab, SavedReviewSessions};
pub use reviews::{CommitReview, CommitReviewProgress, CommitReviewSummary};
pub use settings::GitFetchSettings;
pub use worktree_review::{PatchSide, PatchVersion, StageWorktreePatchResult, WorktreePatch};

use category_settings::{CategorySettings, SETTINGS_PATH, validate_path};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

pub struct Application {
    database: PathBuf,
    settings: CategorySettings,
    active_review: Mutex<Option<i64>>,
    active_snapshot: Mutex<Option<Arc<ActiveSnapshot>>>,
    patches: patches::ActivePatches,
    commit_history: Mutex<Option<commit_history::CommitHistory>>,
}

struct ActiveSnapshot {
    _storage: tempfile::TempDir,
    objects: git::ReviewObjects,
    checkout: PathBuf,
    end: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Registration {
    pub checkout: PathBuf,
    pub project: Project,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: i64,
    pub name: String,
    pub main_checkout: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_known_checkout: Option<PathBuf>,
    pub worktrees: Vec<Worktree>,
    pub worktree_error: Option<String>,
    pub pin_position: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub github_repository: Option<GitHubRepository>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub github_remotes: Vec<GitHubRemote>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectVisibility {
    pub project_id: i64,
    pub removed: bool,
}

#[derive(Serialize)]
pub struct Worktree {
    pub path: PathBuf,
    pub branch: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Revisions {
    pub branches: Vec<String>,
    pub remote_branches: Vec<String>,
    pub synced_remote_branches: Vec<String>,
    pub tags: Vec<String>,
    pub default_branch: Option<String>,
    pub current_branch: Option<String>,
    pub has_head: bool,
    pub head_commit: Option<String>,
    pub upstream_behind: usize,
}

#[derive(Serialize)]
pub struct Commit {
    pub id: String,
    pub subject: String,
    pub author: String,
    pub timestamp: Option<i64>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ComparisonMode {
    Between,
    Divergence,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    pub base_label: String,
    pub target_label: String,
    pub mode: ComparisonMode,
    pub base: String,
    pub start: String,
    pub end: String,
    pub files: Vec<ChangedFile>,
}

#[derive(Serialize)]
pub struct ComparisonSession {
    #[serde(flatten)]
    pub comparison: Comparison,
    pub progress: Option<CommitReviewProgress>,
    pub selection: ReviewSelection,
    pub update: ComparisonUpdate,
    pub layout: Option<DiffLayout>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub status: char,
    pub path: String,
    pub previous_path: Option<String>,
    // IPC uses readable labels, with the original bytes attached only when needed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path_bytes: Option<Vec<u8>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_path_bytes: Option<Vec<u8>>,
    pub patch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pages: Option<PatchPages>,
}

impl ChangedFile {
    fn new(status: char, path: &[u8], previous_path: Option<&[u8]>, patch: String) -> Self {
        Self {
            status,
            path: git::display_path(path),
            previous_path: previous_path.map(git::display_path),
            path_bytes: invalid_utf8(path),
            previous_path_bytes: previous_path.and_then(invalid_utf8),
            patch,
            pages: None,
        }
    }

    fn path_bytes(&self) -> &[u8] {
        self.path_bytes.as_deref().unwrap_or(self.path.as_bytes())
    }

    fn previous_path_bytes(&self) -> Option<&[u8]> {
        self.previous_path_bytes
            .as_deref()
            .or_else(|| self.previous_path.as_deref().map(str::as_bytes))
    }
}

fn invalid_utf8(path: &[u8]) -> Option<Vec<u8>> {
    std::str::from_utf8(path).is_err().then(|| path.to_vec())
}

impl Project {
    fn new(id: i64, common_directory: &Path, main_checkout: Option<PathBuf>) -> Self {
        let project_path = main_checkout.as_deref().unwrap_or(common_directory);
        let name = project_path
            .file_name()
            .unwrap_or(project_path.as_os_str())
            .to_string_lossy()
            .into_owned();
        let worktree_error = main_checkout.is_none().then(|| {
            "Git did not identify a main checkout. Add the main checkout to enable project review settings."
                .into()
        });
        Self {
            id,
            name,
            main_checkout,
            last_known_checkout: None,
            worktrees: Vec::new(),
            worktree_error,
            pin_position: None,
            github_repository: None,
            github_remotes: Vec::new(),
        }
    }

    fn detect_github_repository(&mut self, aliases: &mut project_sources::SshAliases) {
        self.github_remotes = self
            .main_checkout
            .as_deref()
            .or_else(|| {
                self.worktrees
                    .first()
                    .map(|worktree| worktree.path.as_path())
            })
            .map(|checkout| project_sources::checkout_github_remotes(checkout, aliases))
            .unwrap_or_default();
        self.github_repository = self.github_remotes.first().map(|remote| GitHubRepository {
            account_id: None,
            id: None,
            full_name: remote.full_name.clone(),
        });
    }
}

impl Application {
    pub fn new(database: PathBuf) -> Self {
        let settings = CategorySettings::new(database.parent().unwrap_or_else(|| Path::new(".")));
        Self::with_settings(database, settings)
    }

    pub fn with_settings(database: PathBuf, settings: CategorySettings) -> Self {
        Self {
            database,
            settings,
            active_review: Default::default(),
            active_snapshot: Default::default(),
            patches: Default::default(),
            commit_history: Default::default(),
        }
    }

    pub fn settings(&self) -> &CategorySettings {
        &self.settings
    }

    pub fn register_project(&self, checkout: &Path) -> Result<Registration, String> {
        let checkout = git::checkout_root(checkout)?;
        let common_directory = git::common_directory(&checkout)?;
        let (mut main_checkout, mut worktrees) = git::worktrees(&common_directory, &checkout)?;
        let mut connection = self.connect()?;
        let transaction = connection
            .transaction()
            .map_err(|error| format!("Cannot register project: {error}"))?;
        let (id, registered_main): (i64, String) = transaction.query_row(
                "INSERT INTO projects (common_directory, main_checkout) VALUES (?1, ?2)
                 ON CONFLICT (common_directory) DO UPDATE SET main_checkout = COALESCE(
                    NULLIF(excluded.main_checkout, excluded.common_directory), projects.main_checkout
                 )
                 RETURNING id, main_checkout",
                params![
                    path_text(&common_directory)?,
                    path_text(main_checkout.as_deref().unwrap_or(&common_directory))?,
                ],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|error| format!("Cannot register project: {error}"))?;
        if main_checkout.is_none() && Path::new(&registered_main) != common_directory {
            (main_checkout, worktrees) =
                git::worktrees(&common_directory, Path::new(&registered_main))?;
        }
        let mut project = Project::new(id, &common_directory, main_checkout);
        if project.main_checkout.is_none() {
            project.last_known_checkout = Some(PathBuf::from(registered_main));
        }
        project.worktrees = worktrees;
        let restore_project = || {
            restore_project_sidebar(&transaction, &mut project)?;
            transaction.commit()
        };
        restore_project().map_err(|error| format!("Cannot register project: {error}"))?;
        project.detect_github_repository(&mut project_sources::SshAliases::default());
        Ok(Registration { project, checkout })
    }

    pub fn rename_project(&self, id: i64, name: &str) -> Result<String, String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("Enter a project display name.".into());
        }
        let saved = self
            .connect()?
            .execute(
                "INSERT INTO project_names (project_id, name)
                 SELECT id, ?2 FROM projects
                 LEFT JOIN project_sidebar ON project_sidebar.project_id = id
                 WHERE id = ?1 AND NOT COALESCE(removed, 0)
                 ON CONFLICT (project_id) DO UPDATE SET name = excluded.name",
                params![id, name],
            )
            .map_err(|error| format!("Cannot rename project: {error}"))?;
        if saved == 0 {
            return Err("This project is no longer in Diffest.".into());
        }
        Ok(name.into())
    }

    pub fn save_project_sidebar(
        &self,
        previous_pinned_project_ids: &[i64],
        pinned_project_ids: &[i64],
        visibility: Option<ProjectVisibility>,
    ) -> Result<(), String> {
        let mut connection = self.connect()?;
        let save = || {
            let transaction =
                connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let stored_pins = {
                let mut query = transaction.prepare(
                    "SELECT project_id FROM project_sidebar
                     WHERE pin_position IS NOT NULL AND NOT removed ORDER BY pin_position",
                )?;
                query
                    .query_map([], |row| row.get::<_, i64>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?
            };
            if stored_pins != previous_pinned_project_ids {
                return Ok(false);
            }
            transaction.execute("DELETE FROM project_sidebar WHERE NOT removed", [])?;
            if let Some(visibility) = visibility {
                if visibility.removed {
                    transaction.execute(
                        "INSERT INTO project_sidebar (project_id, removed) VALUES (?1, 1)
                         ON CONFLICT (project_id) DO NOTHING",
                        [visibility.project_id],
                    )?;
                } else {
                    transaction.execute(
                        "DELETE FROM project_sidebar WHERE project_id = ?1",
                        [visibility.project_id],
                    )?;
                }
            }
            {
                let mut insert_pin = transaction.prepare(
                    "INSERT INTO project_sidebar (project_id, pin_position) VALUES (?1, ?2)
                     ON CONFLICT (project_id) DO NOTHING",
                )?;
                for (position, id) in pinned_project_ids.iter().enumerate() {
                    insert_pin.execute(params![id, position])?;
                }
            }
            transaction.commit()?;
            Ok(true)
        };
        let saved = save()
            .map_err(|error: rusqlite::Error| format!("Cannot save project sidebar: {error}"))?;
        saved.then_some(()).ok_or_else(|| {
            "Pinned projects changed in another window. Reopen Diffest before editing your projects.".into()
        })
    }

    pub fn list_projects(&self) -> Result<Vec<Project>, String> {
        Self::read_projects(&self.connect()?, &mut project_sources::SshAliases::default())
    }

    fn read_projects(
        connection: &Connection,
        aliases: &mut project_sources::SshAliases,
    ) -> Result<Vec<Project>, String> {
        let read_projects = || {
            let mut query = connection.prepare(
                "SELECT id, common_directory, main_checkout, pin_position, name, account_id, repository_id, full_name
                 FROM projects LEFT JOIN project_sidebar ON project_sidebar.project_id = id
                 LEFT JOIN project_names ON project_names.project_id = id
                 LEFT JOIN github_projects ON github_projects.project_id = id
                 WHERE NOT COALESCE(removed, 0) ORDER BY id",
            )?;
            query
                .query_map([], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<i64>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, Option<u64>>(5)?.zip(row.get::<_, Option<u64>>(6)?)
                            .zip(row.get::<_, Option<String>>(7)?),
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()
        };
        let rows = read_projects().map_err(|error| format!("Cannot list projects: {error}"))?;
        rows.into_iter()
            .map(
                |(id, common_directory, main_checkout, pin_position, name, github)| {
                    let mut project = if let Some(((account_id, repository_id), full_name)) = github {
                        Project::github(id, account_id, repository_id, full_name)
                    } else {
                        let common_directory = Path::new(&common_directory);
                        let mut project =
                            match git::worktrees(common_directory, Path::new(&main_checkout)) {
                                Ok((main_checkout, worktrees)) => {
                                    let mut project =
                                        Project::new(id, common_directory, main_checkout);
                                    project.worktrees = worktrees;
                                    project
                                }
                                Err(error) => {
                                    let mut project = Project::new(id, common_directory, None);
                                    project.worktree_error = Some(error);
                                    project
                                }
                            };
                        if project.main_checkout.is_none() {
                            project.last_known_checkout = Some(PathBuf::from(main_checkout));
                        }
                        project.detect_github_repository(aliases);
                        project
                    };
                    project.pin_position = pin_position;
                    if let Some(name) = name {
                        project.name = name;
                    }
                    Ok(project)
                },
            )
            .collect()
    }

    pub fn require_registered_checkout(
        &self,
        checkout: &Path,
        require_main: bool,
    ) -> Result<PathBuf, String> {
        let denied = "Select a registered Diffest checkout.";
        let supplied = checkout.canonicalize().map_err(|_| denied)?;
        let root = git::checkout_root(&supplied).map_err(|_| denied)?;
        if supplied != root {
            return Err(denied.into());
        }
        let common = git::common_directory(&root).map_err(|_| denied)?;
        let main: String = self
            .connect()?
            .query_row(
                "SELECT main_checkout FROM projects
                 LEFT JOIN project_sidebar ON project_id = id
                 WHERE common_directory = ?1 AND NOT COALESCE(removed, 0)",
                [path_text(&common)?],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("Cannot check project registration: {error}"))?
            .ok_or(denied)?;
        let (main, worktrees) = git::worktrees(&common, Path::new(&main))?;
        let registered = if require_main {
            main.as_deref() == Some(root.as_path())
        } else {
            worktrees.iter().any(|worktree| worktree.path == root)
        };
        if !registered {
            return Err(denied.into());
        }
        if require_main {
            validate_path(&root.join(SETTINGS_PATH), true)?;
        }
        Ok(root)
    }

    pub fn open_worktree(&self, checkout: &Path) -> Result<Revisions, String> {
        git::revisions(&git::checkout_root(checkout)?)
    }

    pub fn worktree_head_watch_path(&self, checkout: &Path) -> Result<PathBuf, String> {
        git::worktree_head_watch_path(&self.require_registered_checkout(checkout, false)?)
    }

    pub fn refresh_worktree_head(
        &self,
        checkout: &Path,
        branch: Option<&str>,
        commit: Option<&str>,
    ) -> Result<Option<Revisions>, String> {
        let checkout = self.require_registered_checkout(checkout, false)?;
        let (current_branch, head_commit) = git::worktree_head(&checkout);
        if current_branch.as_deref() == branch && head_commit.as_deref() == commit {
            return Ok(None);
        }
        git::revisions(&checkout).map(Some)
    }

    pub fn fetch_revisions(&self, checkout: &Path) -> Result<Revisions, String> {
        self.fetch(checkout, false)
    }

    pub fn fetch_background_revisions(&self, checkout: &Path) -> Result<Revisions, String> {
        self.fetch(checkout, true)
    }

    fn fetch(&self, checkout: &Path, background: bool) -> Result<Revisions, String> {
        let checkout = self.require_registered_checkout(checkout, false)?;
        git::fetch_branches(&checkout, background)?;
        self.check_deleted_reviews(&checkout)?;
        git::revisions(&checkout)
    }

    pub fn prepare_pull_comparison(
        &self,
        checkout: &Path,
        repository: &str,
        number: u32,
        revisions: [&str; 2],
        merge_base: Option<&str>,
        status: char,
    ) -> Result<String, String> {
        let checkout = self.require_registered_checkout(checkout, false)?;
        Self::pull_comparison_start(
            &checkout, repository, number, revisions, merge_base, status, None,
        )
    }

    pub fn compare_pull_files(
        &self,
        checkout: &Path,
        repository: &str,
        number: u32,
        revisions: [&str; 2],
        merge_base: Option<&str>,
    ) -> Result<Vec<ChangedFile>, String> {
        let checkout = self.require_registered_checkout(checkout, false)?;
        // The checkout is a read-only alternate. Only the indexed patch pages
        // need to outlive this comparison, even if Git had to fetch the PR.
        let (_storage, objects) = Self::temporary_review_objects(&checkout)?;
        let start = Self::pull_comparison_start(
            &checkout, repository, number, revisions, merge_base, 'M', Some(&objects),
        )?;
        git::compare_commits(&checkout, &start, revisions[1], Some(&objects), |_| {})
    }

    fn pull_comparison_start(
        checkout: &Path,
        repository: &str,
        number: u32,
        [base, head]: [&str; 2],
        merge_base: Option<&str>,
        status: char,
        objects: Option<&git::ReviewObjects>,
    ) -> Result<String, String> {
        let remote = project_sources::checkout_github_remotes(
            checkout,
            &mut project_sources::SshAliases::default(),
        )
        .into_iter()
        .find(|remote| remote.full_name.eq_ignore_ascii_case(repository))
        .ok_or("The checkout has no remote for this pull request’s repository.")?;
        if [base, head].into_iter().chain(merge_base).any(|sha| {
            sha.len() != 40 || !sha.bytes().all(|byte| byte.is_ascii_hexdigit())
        }) {
            return Err("The pull request revision is invalid.".into());
        }
        let before = (status != 'A').then_some(merge_base.unwrap_or(base));
        let after = (status != 'D' || merge_base.is_none()).then_some(head);
        let missing: Vec<_> = [before, after]
            .into_iter()
            .flatten()
            .filter(|commit| git::resolve_commit_in(checkout, commit, objects).is_err())
            .collect();
        if !missing.is_empty() {
            git::fetch_pull_objects(checkout, &remote.name, number, &missing, objects)?;
        }
        if status == 'A' {
            // Added files only read the pinned head.
            return Ok(base.to_owned());
        }
        match merge_base {
            Some(start) => git::resolve_commit_in(checkout, start, objects),
            None => git::merge_base(checkout, base, head, objects),
        }
    }

    pub fn switch_branch(&self, checkout: &Path, branch: &str) -> Result<Revisions, String> {
        let checkout = self.require_registered_checkout(checkout, false)?;
        git::switch_branch(&checkout, branch)?;
        git::revisions(&checkout)
    }

    pub fn pull_revisions(&self, checkout: &Path, rebase: bool) -> Result<Revisions, String> {
        let checkout = self.require_registered_checkout(checkout, false)?;
        git::pull_branch(&checkout, rebase)?;
        self.check_deleted_reviews(&checkout)?;
        git::revisions(&checkout)
    }

    pub fn compare_revisions(
        &self,
        checkout: &Path,
        base: &str,
        target: &str,
        mode: ComparisonMode,
    ) -> Result<Comparison, String> {
        let checkout = git::checkout_root(checkout)?;
        let objects = (target == "Working tree")
            .then(|| self.review_objects(&checkout))
            .transpose()?;
        let resolved = git::resolve_commit(&checkout, base)?;
        Self::compare_with_objects(
            &checkout,
            &resolved,
            target,
            mode,
            (base, target),
            objects.as_ref(),
            |_| {},
        )
    }

    fn compare_with_objects(
        checkout: &Path,
        base: &str,
        target: &str,
        mode: ComparisonMode,
        labels: (&str, &str),
        objects: Option<&git::ReviewObjects>,
        paths: impl FnOnce(Vec<String>),
    ) -> Result<Comparison, String> {
        let base = base.to_owned();
        let head = if objects.is_some() { "HEAD" } else { target };
        let end = git::resolve_commit(checkout, head)?;
        let start = match mode {
            ComparisonMode::Between => base.clone(),
            ComparisonMode::Divergence => git::merge_base(checkout, &base, &end, None)?,
        };
        let end = match objects {
            Some(objects) => git::snapshot_worktree(checkout, objects)?,
            None => end,
        };
        let files = git::compare_commits(checkout, &start, &end, objects, paths)?;
        Ok(Comparison {
            base_label: labels.0.into(),
            target_label: labels.1.into(),
            mode,
            base,
            start,
            end,
            files,
        })
    }

    fn review_objects(&self, checkout: &Path) -> Result<git::ReviewObjects, String> {
        let common_directory = git::common_directory(checkout)?;
        let key = Sha256::digest(path_text(&common_directory)?.as_bytes());
        let database = std::path::absolute(&self.database)
            .map_err(|error| format!("Cannot locate comparison storage: {error}"))?;
        Self::objects_with_alternate(
            &common_directory,
            database
                .with_extension("review-objects")
                .join(format!("{key:x}")),
        )
    }

    fn temporary_review_objects(
        checkout: &Path,
    ) -> Result<(tempfile::TempDir, git::ReviewObjects), String> {
        let storage = patches::review_directory()
            .map_err(|error| format!("Cannot create temporary review storage: {error}"))?;
        let directory = std::path::absolute(storage.path())
            .map_err(|error| format!("Cannot locate temporary review storage: {error}"))?;
        let objects = Self::objects_with_alternate(&git::common_directory(checkout)?, directory)?;
        Ok((storage, objects))
    }

    fn objects_with_alternate(
        common_directory: &Path,
        directory: PathBuf,
    ) -> Result<git::ReviewObjects, String> {
        let project_objects = common_directory.join("objects");
        let alternate = path_text(&project_objects)?
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('\n', "\\n")
            .replace('\r', "\\r");
        Ok(git::ReviewObjects {
            directory,
            alternate: format!("\"{alternate}\""),
        })
    }

    fn connect(&self) -> Result<Connection, String> {
        if let Some(parent) = self.database.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Cannot create app data directory: {error}"))?;
        }
        let open_database = || {
            let connection = Connection::open(&self.database)?;
            connection.execute_batch(
                "CREATE TABLE IF NOT EXISTS projects (
                    id INTEGER PRIMARY KEY,
                    common_directory TEXT NOT NULL UNIQUE,
                    main_checkout TEXT NOT NULL
                )",
            )?;
            connection.execute_batch(reviews::SCHEMA)?;
            connection.execute_batch(patches::SCHEMA)?;
            connection.execute_batch(
                "CREATE TABLE IF NOT EXISTS project_sidebar (
                    project_id INTEGER PRIMARY KEY REFERENCES projects(id),
                    pin_position INTEGER,
                    removed INTEGER NOT NULL DEFAULT 0
                )",
            )?;
            connection.execute_batch(
                "CREATE TABLE IF NOT EXISTS project_names (
                    project_id INTEGER PRIMARY KEY REFERENCES projects(id),
                    name TEXT NOT NULL
                )",
            )?;
            connection.execute_batch(diff_layout::SCHEMA)?;
            connection.execute_batch(review_sessions::SCHEMA)?;
            connection.execute_batch(comparison_reviews::SCHEMA)?;
            connection.execute_batch(worktree_review::SCHEMA)?;
            connection.execute_batch(settings::SCHEMA)?;
            connection.execute_batch(project_sources::SCHEMA)?;
            connection.execute_batch(project_icons::SCHEMA)?;
            Ok::<_, rusqlite::Error>(connection)
        };
        open_database().map_err(|error| format!("Cannot open {}: {error}", self.database.display()))
    }
}

fn restore_project_sidebar(
    transaction: &Transaction<'_>,
    project: &mut Project,
) -> rusqlite::Result<()> {
    transaction.execute(
        "DELETE FROM project_sidebar WHERE project_id = ?1 AND removed",
        [project.id],
    )?;
    let (pin_position, name): (Option<i64>, Option<String>) = transaction.query_row(
        "SELECT pin_position, name FROM projects
         LEFT JOIN project_sidebar ON project_sidebar.project_id = id
         LEFT JOIN project_names ON project_names.project_id = id
         WHERE id = ?1",
        [project.id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    project.pin_position = pin_position;
    if let Some(name) = name {
        project.name = name;
    }
    Ok(())
}

fn path_text(path: &Path) -> Result<&str, String> {
    path.to_str()
        .ok_or_else(|| format!("Path is not UTF-8: {}", path.display()))
}
