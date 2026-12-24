use crate::{
    Application, ChangedFile, FileDetails, FileRead, PatchPages, file_details::tree_version, git,
    project_sources,
};
use serde::Serialize;
use std::{
    borrow::Cow,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pages: Option<PatchPages>,
    pub additions: usize,
    pub deletions: usize,
}

fn changed_lines(patch: &str, pages: Option<&PatchPages>) -> (usize, usize) {
    if let Some(pages) = pages {
        return (pages.added, pages.removed);
    }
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
        changed_lines(&self.patch, self.pages.as_ref()) != (self.additions, self.deletions)
    }

    pub fn recover_patch(&mut self, patch: String, pages: Option<PatchPages>) {
        if changed_lines(&patch, pages.as_ref()) == (self.additions, self.deletions)
            && self.matches_patch(&patch, pages.as_ref())
        {
            self.patch = patch;
            self.pages = pages;
        }
    }

    // GitHub may omit the end of a patch. Read at most one API patch and
    // stream the matching prefix of the potentially much larger Git diff.
    pub fn matches_patch(&self, patch: &str, pages: Option<&PatchPages>) -> bool {
        let expected = match &self.pages {
            None => Cow::Borrowed(self.patch.as_str()),
            Some(source) => {
                let mut text = String::new();
                for index in 0..source.rows.len() {
                    let Ok(page) = source.read(index) else {
                        return false;
                    };
                    text.push_str(&page.text);
                }
                Cow::Owned(text)
            }
        };
        let mut remaining = expected.trim_end_matches('\n').as_bytes();
        let mut started = false;
        for index in 0..pages.map_or(1, |pages| pages.rows.len()) {
            if remaining.is_empty() {
                return true;
            }
            let page;
            let mut chunk = match pages {
                None => patch,
                Some(pages) => {
                    let Ok(data) = pages.read(index) else {
                        return false;
                    };
                    page = data;
                    &page.text
                }
            };
            if !started {
                if !chunk.starts_with("@@ ") {
                    let Some(offset) = chunk.find("\n@@ ") else {
                        continue;
                    };
                    chunk = &chunk[offset + 1..];
                }
                started = true;
            }
            let n = remaining.len().min(chunk.len());
            if remaining[..n] != chunk.as_bytes()[..n] {
                return false;
            }
            remaining = &remaining[n..];
        }
        remaining.is_empty()
    }

    pub fn same_change(&self, other: &Self) -> bool {
        self.path == other.path
            && self.previous_path == other.previous_path
            && self.status == other.status
            && self.additions == other.additions
            && self.deletions == other.deletions
    }

    fn from_git(file: ChangedFile) -> Self {
        let (additions, deletions) = changed_lines(&file.patch, file.pages.as_ref());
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
            pages: file.pages,
        }
    }
}

pub enum PullRead {
    Open { fetch: Option<u32>, commits: usize },
    File { status: char },
}

pub struct PullComparison {
    checkout: PathBuf,
    repository: String,
    start: String,
    head: String,
    fetched: Option<(tempfile::TempDir, git::ReviewObjects)>,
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
        let mut fetched = None;
        match read {
            PullRead::Open { fetch, commits } => {
                let missing: Vec<_> = [start.as_str(), head]
                    .into_iter()
                    .filter(|commit| !git::has_pull_commit(&checkout, commit, None))
                    .collect();
                if !missing.is_empty() {
                    // Keep the checkout a read-only alternate. A Git fetch has no byte limit.
                    let number =
                        fetch.ok_or("The pull request commits are not in the checkout.")?;
                    let (storage, objects) = Self::temporary_review_objects(&checkout)?;
                    git::fetch_pull_objects(&checkout, &remote.name, number, &missing, &objects)?;
                    fetched = Some((storage, objects));
                }
                if merge_base.is_none() {
                    // An empty binary patch cannot tell whether the base absorbed
                    // part of the PR. Verify the commit range as well as the files.
                    let git = |args: &[&str]| {
                        git::git_with_objects(
                            &checkout,
                            args,
                            &[],
                            Some(git::ObjectSource::Pull(
                                fetched.as_ref().map(|(_, objects)| objects),
                            )),
                        )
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
                    && (merge_base.is_none() || !git::has_pull_commit(&checkout, &start, None)))
                    || (status != 'D' && !git::has_pull_commit(&checkout, head, None))
                {
                    return Err("The pull request commits are not in the checkout.".into());
                }
            }
        }
        Ok(PullComparison {
            checkout,
            repository: repository.to_owned(),
            start,
            head: head.to_owned(),
            fetched,
        })
    }
}

impl PullComparison {
    fn source(&self) -> git::ObjectSource<'_> {
        git::ObjectSource::Pull(self.fetched.as_ref().map(|(_, objects)| objects))
    }

    pub fn has_fetched_objects(&self) -> bool {
        self.fetched.is_some()
    }

    pub fn matches(
        &self,
        checkout: &Path,
        repository: &str,
        start: Option<&str>,
        head: &str,
    ) -> bool {
        self.checkout == checkout
            && self.repository.eq_ignore_ascii_case(repository)
            && Some(self.start.as_str()) == start
            && self.head == head
    }

    pub fn start(&self) -> &str {
        &self.start
    }

    pub fn files(&self) -> Result<Vec<ChangedFile>, String> {
        git::compare_commits(
            &self.checkout,
            &self.start,
            &self.head,
            Some(self.source()),
            |_| {},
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
                if !original.same_change(&file)
                    || !original.matches_patch(&file.patch, file.pages.as_ref())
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
                Some(self.source()),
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
