use crate::{
    Application, ChangedFile, FileDetails, FileRead, file_details::tree_version, git,
    project_sources,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullFile {
    pub path: String,
    pub previous_path: Option<String>,
    pub status: char,
    pub patch: String,
    pub additions: u32,
    pub deletions: u32,
}

fn changed_lines(patch: &str) -> (u32, u32) {
    let mut additions = 0;
    let mut deletions = 0;
    for line in patch.lines().skip_while(|line| !line.starts_with("@@ ")) {
        if line.starts_with('+') {
            additions += 1;
        } else if line.starts_with('-') {
            deletions += 1;
        }
    }
    (additions, deletions)
}

impl PullFile {
    pub fn needs_patch(&self) -> bool {
        changed_lines(&self.patch) != (self.additions, self.deletions)
    }

    pub fn same_change(&self, other: &Self) -> bool {
        self.path == other.path
            && self.previous_path == other.previous_path
            && self.status == other.status
            && self.additions == other.additions
            && self.deletions == other.deletions
    }

    fn from_git(file: ChangedFile) -> Self {
        let (additions, deletions) = changed_lines(&file.patch);
        // Keep the preview for a rename without text changes, including images.
        let patch = if file.status == 'R' && additions == 0 && deletions == 0 {
            String::new()
        } else {
            file.patch
        };
        Self {
            path: file.path,
            previous_path: file.previous_path,
            status: file.status,
            additions,
            deletions,
            patch,
        }
    }
}

pub enum PullRead {
    Open { number: u32, commits: usize },
    File { status: char },
}

pub struct PullComparison {
    checkout: PathBuf,
    start: String,
    head: String,
}

impl Application {
    pub fn prepare_pull_comparison(
        &self,
        checkout: &Path,
        repository: &str,
        [base, head]: [&str; 2],
        merge_base: Option<&str>,
        read: PullRead,
    ) -> Result<PullComparison, String> {
        let checkout = self.require_registered_checkout(checkout, false)?;
        let remote = project_sources::checkout_github_remotes(
            &checkout,
            &mut project_sources::SshAliases::default(),
        )
        .into_iter()
        .find(|remote| remote.full_name.eq_ignore_ascii_case(repository))
        .ok_or("The checkout has no remote for this pull request’s repository.")?;
        if [base, head]
            .into_iter()
            .chain(merge_base)
            .any(|sha| sha.len() != 40 || !sha.bytes().all(|byte| byte.is_ascii_hexdigit()))
        {
            return Err("The pull request revision is invalid.".into());
        }
        let mut start = merge_base.unwrap_or(base).to_owned();
        match read {
            PullRead::Open { number, commits } => {
                let missing: Vec<_> = [start.as_str(), head]
                    .into_iter()
                    .filter(|commit| !git::has_pull_commit(&checkout, commit))
                    .collect();
                if !missing.is_empty() {
                    git::fetch_pull_objects(&checkout, &remote.name, number, &missing)?;
                }
                if merge_base.is_none() {
                    // An empty binary patch cannot tell whether the base absorbed
                    // part of the PR. Verify the commit range as well as the files.
                    let git = |args: &[&str]| {
                        git::git_with_objects(&checkout, args, &[], Some(git::ObjectSource::Pull))
                    };
                    let count = git(&["rev-list", "--count", &format!("{base}..{head}")])?;
                    if String::from_utf8_lossy(&count).trim_end() != commits.to_string() {
                        return Err("The comparison does not include the reviewed commits.".into());
                    }
                    let output = git(&["merge-base", "--all", base, head])?;
                    let sha = String::from_utf8_lossy(&output);
                    if sha.lines().count() != 1 {
                        return Err("The pull request has no unique comparison base.".into());
                    }
                    start = sha.trim_end().to_owned();
                }
            }
            PullRead::File { status } => {
                if (status != 'A'
                    && (merge_base.is_none() || !git::has_pull_commit(&checkout, &start)))
                    || (status != 'D' && !git::has_pull_commit(&checkout, head))
                {
                    return Err("The pull request commits are not in the checkout.".into());
                }
            }
        }
        Ok(PullComparison {
            checkout,
            start,
            head: head.to_owned(),
        })
    }
}

impl PullComparison {
    pub fn start(&self) -> &str {
        &self.start
    }

    pub fn files(&self) -> Result<Vec<ChangedFile>, String> {
        git::compare_commits(
            &self.checkout,
            &self.start,
            &self.head,
            Some(git::ObjectSource::Pull),
        )
    }

    /// Keep GitHub's paths, order and line coordinates. Only fill omissions after the
    /// local comparison agrees with all the evidence returned by the PR endpoint.
    pub fn recover_files(&self, files: &mut Vec<PullFile>, expected: usize) -> Result<(), String> {
        let local = self.files()?;
        let mismatch = "The checkout comparison does not match the pull request.";
        if local.len() != expected
            || local.iter().any(|file| {
                file.path_bytes.is_some()
                    || file.previous_path_bytes.is_some()
                    || file.status == 'T'
            })
        {
            return Err(mismatch.into());
        }
        let known: HashMap<_, _> = files
            .iter()
            .enumerate()
            .map(|(index, file)| (file.path.as_str(), index))
            .collect();
        let mut recovered = Vec::new();
        let mut matched = 0;
        for file in local {
            let file = PullFile::from_git(file);
            let index = known.get(file.path.as_str()).copied();
            if let Some(index) = index {
                let original = &files[index];
                let hunks = file
                    .patch
                    .find("\n@@ ")
                    .map_or("", |start| &file.patch[start + 1..]);
                if !original.same_change(&file)
                    || !hunks.starts_with(original.patch.trim_end_matches('\n'))
                {
                    return Err(mismatch.into());
                }
                matched += 1;
                if !original.needs_patch() {
                    continue;
                }
            }
            recovered.push((index, file));
        }
        if matched != files.len() {
            return Err(mismatch.into());
        }
        for (index, file) in recovered {
            if let Some(index) = index {
                files[index] = file;
            } else {
                files.push(file);
            }
        }
        Ok(())
    }

    pub fn file_versions(
        &self,
        path: &str,
        previous_path: Option<&str>,
        status: char,
        read: FileRead,
    ) -> Result<FileDetails, String> {
        let version = |commit: &str, path: &str| {
            let details = tree_version(
                &self.checkout,
                commit,
                path.as_bytes(),
                Some(git::ObjectSource::Pull),
                read,
            );
            if details.byte_size.is_none() && details.format != Some("Submodule") {
                return Err("The file version is unavailable in the checkout.".to_owned());
            }
            Ok(details)
        };
        Ok(FileDetails {
            before: (status != 'A')
                .then(|| version(&self.start, previous_path.unwrap_or(path)))
                .transpose()?,
            after: (status != 'D')
                .then(|| version(&self.head, path))
                .transpose()?,
        })
    }
}
