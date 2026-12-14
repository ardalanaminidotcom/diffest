use crate::{Application, Project, Registration, git, restore_project_sidebar};
use rusqlite::{TransactionBehavior, params};
use serde::Serialize;
use std::{
    fs,
    path::{Component, Path},
};

pub(crate) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS github_projects (
        project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        account_id INTEGER NOT NULL,
        repository_id INTEGER NOT NULL,
        full_name TEXT NOT NULL,
        UNIQUE (account_id, repository_id)
    );";

// GitHub account IDs are positive. Keep the existing database key for account-owned projects.
const PUBLIC_PROJECT_ACCOUNT_ID: u64 = 0;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepository {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<u64>,
    pub full_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRemote {
    pub name: String,
    pub full_name: String,
}

impl Project {
    pub(crate) fn github(id: i64, account_id: u64, repository_id: u64, full_name: String) -> Self {
        let name = full_name
            .rsplit('/')
            .next()
            .unwrap_or(&full_name)
            .to_owned();
        Self {
            id,
            name,
            main_checkout: None,
            last_known_checkout: None,
            worktrees: Vec::new(),
            worktree_error: None,
            pin_position: None,
            github_remotes: Vec::new(),
            github_repository: Some(GitHubRepository {
                account_id: (account_id != PUBLIC_PROJECT_ACCOUNT_ID).then_some(account_id),
                id: Some(repository_id),
                full_name,
            }),
        }
    }
}

impl Application {
    pub fn register_github_project(
        &self,
        account_id: Option<u64>,
        repository_id: u64,
        full_name: &str,
    ) -> Result<Project, String> {
        if !valid_full_name(full_name) {
            return Err("Enter a GitHub repository in owner/repository form.".into());
        }
        let account_id = account_id.unwrap_or(PUBLIC_PROJECT_ACCOUNT_ID);
        let mut db = self.connect()?;
        let transaction = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| format!("Cannot add GitHub repository: {error}"))?;
        if let Some(project) = Self::read_projects(&transaction)?
            .into_iter()
            .find(|project| {
                !project.worktrees.is_empty()
                    && project
                        .github_remotes
                        .iter()
                        .any(|remote| remote.full_name.eq_ignore_ascii_case(full_name))
            })
        {
            return Ok(project);
        }
        let register = || {
            // Existing project IDs key pinning, renames, and removal. The GitHub key cannot collide
            // with the canonical absolute filesystem paths used for local projects.
            let id = transaction.query_row(
                "INSERT INTO projects (common_directory, main_checkout) VALUES (?1, '')
                 ON CONFLICT (common_directory) DO UPDATE SET main_checkout = '' RETURNING id",
                [format!("github:{account_id}:{repository_id}")],
                |row| row.get(0),
            )?;
            transaction.execute(
                "INSERT INTO github_projects (project_id, account_id, repository_id, full_name) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (project_id) DO UPDATE SET full_name = excluded.full_name",
                params![id, account_id, repository_id, full_name],
            )?;
            let mut project = Project::github(id, account_id, repository_id, full_name.into());
            restore_project_sidebar(&transaction, &mut project)?;
            transaction.commit()?;
            Ok::<_, rusqlite::Error>(project)
        };
        register().map_err(|error| format!("Cannot add GitHub repository: {error}"))
    }

    pub fn clone_project(
        &self,
        source: &str,
        parent: &Path,
        name: &str,
    ) -> Result<Registration, String> {
        let source = source.trim();
        if source.is_empty() {
            return Err("Enter a Git URL.".into());
        }
        let name = name.trim();
        if name.contains(['/', '\\', ':'])
            || !matches!(
                Path::new(name).components().next(),
                Some(Component::Normal(_))
            )
        {
            return Err("Enter a URL with a valid repository folder name.".into());
        }
        let parent = parent
            .canonicalize()
            .map_err(|error| format!("Cannot open destination folder: {error}"))?;
        let checkout = parent.join(name);
        fs::create_dir(&checkout)
            .map_err(|error| format!("Cannot create {}: {error}", checkout.display()))?;
        if let Err(error) = git::git_with_paths(
            &parent,
            &["clone", "--quiet", "--no-recurse-submodules", "--", source],
            &[checkout.as_os_str()],
        ) {
            // Git cleans up an interrupted clone. Remove our reservation only if it is empty.
            let _ = fs::remove_dir(&checkout);
            return Err(error);
        }
        self.register_project(&checkout).map_err(|error| {
            format!(
                "Cloned to {}. Use Add a local project and choose this folder to finish adding it. {error}",
                checkout.display()
            )
        })
    }
}

pub(crate) fn checkout_github_remotes(checkout: &Path) -> Vec<GitHubRemote> {
    let Ok(output) = git::git(checkout, &["remote", "-v"]) else {
        return Vec::new();
    };
    let output = String::from_utf8_lossy(&output);
    let mut remotes: Vec<_> = output
        .lines()
        .filter_map(|line| {
            let (remote, url) = line.strip_suffix(" (fetch)")?.split_once('\t')?;
            Some(GitHubRemote {
                name: remote.into(),
                full_name: github_name_from_remote(url)?.into(),
            })
        })
        .collect();
    remotes.sort_by_key(|remote| remote.name != "origin");
    remotes
}

fn github_name_from_remote(url: &str) -> Option<&str> {
    let path = if let Some((scheme, address)) = url.split_once("://") {
        let (authority, path) = address.split_once('/')?;
        let host = authority.rsplit('@').next()?.split(':').next()?;
        let github = host.eq_ignore_ascii_case("github.com")
            || (scheme == "ssh" && host.eq_ignore_ascii_case("ssh.github.com"));
        if !github || !matches!(scheme, "https" | "http" | "ssh" | "git") {
            return None;
        }
        path
    } else {
        let (authority, path) = url.split_once(':')?;
        if !authority
            .rsplit('@')
            .next()?
            .eq_ignore_ascii_case("github.com")
        {
            return None;
        }
        path
    };
    let path = path.trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    valid_full_name(path).then_some(path)
}

fn valid_full_name(name: &str) -> bool {
    let valid_part = |part: &str| {
        !matches!(part, "" | "." | "..")
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
    };
    name.split_once('/')
        .is_some_and(|(owner, name)| valid_part(owner) && valid_part(name))
}
