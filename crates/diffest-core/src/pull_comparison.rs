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
        self.patch.is_empty() || changed_lines(&self.patch) != (self.additions, self.deletions)
    }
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
        fetch_pull: Option<u32>,
        [base, head]: [&str; 2],
        merge_base: Option<&str>,
        status: char,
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
        let before = (status != 'A').then_some(merge_base.unwrap_or(base));
        let after = (status != 'D' || merge_base.is_none()).then_some(head);
        let missing: Vec<_> = [before, after]
            .into_iter()
            .flatten()
            .filter(|commit| !git::has_pull_commit(&checkout, commit))
            .collect();
        if !missing.is_empty() {
            let number = fetch_pull.ok_or("The pull request commits are not in the checkout.")?;
            git::fetch_pull_objects(&checkout, &remote.name, number, &missing)?;
        }
        let start = match merge_base {
            Some(start) => start.to_owned(),
            None if status == 'A' => base.to_owned(),
            None => {
                let output = git::git_with_objects(
                    &checkout,
                    &["merge-base", "--all", base, head],
                    &[],
                    Some(&git::ReviewObjects::Pull),
                )?;
                let sha = String::from_utf8_lossy(&output);
                if sha.lines().count() != 1 {
                    return Err("The pull request has no unique comparison base.".into());
                }
                sha.trim_end().to_owned()
            }
        };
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
            Some(&git::ReviewObjects::Pull),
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
            let (additions, deletions) = changed_lines(&file.patch);
            let index = known.get(file.path.as_str()).copied();
            if let Some(index) = index {
                let original = &files[index];
                let hunks = file
                    .patch
                    .find("\n@@ ")
                    .map_or("", |start| &file.patch[start + 1..]);
                if original.status != file.status
                    || original.previous_path != file.previous_path
                    || (original.additions, original.deletions) != (additions, deletions)
                    || !hunks.starts_with(original.patch.trim_end_matches('\n'))
                {
                    return Err(mismatch.into());
                }
                matched += 1;
                if !original.needs_patch() {
                    continue;
                }
            }
            recovered.push((
                index,
                PullFile {
                    path: file.path,
                    previous_path: file.previous_path,
                    status: file.status,
                    patch: file.patch,
                    additions,
                    deletions,
                },
            ));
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
                Some(&git::ReviewObjects::Pull),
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
