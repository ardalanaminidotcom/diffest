use crate::{
    Application, ChangedFile, FileDetails, FileRead, PatchPages, file_details::tree_version, git,
    project_sources,
};
use serde::Serialize;
use std::{
    borrow::Cow,
    collections::{BTreeSet, HashMap, HashSet},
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
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unavailable: bool,
}

fn changed_lines(patch: &str, pages: Option<&PatchPages>) -> (usize, usize) {
    if let Some(pages) = pages {
        return (pages.added, pages.removed);
    }
    let mut additions = 0;
    let mut deletions = 0;
    let mut in_hunk = false;
    for line in patch.lines() {
        if line.starts_with("diff --git ") {
            in_hunk = false;
        } else if line.starts_with("@@ ") {
            in_hunk = true;
        } else if in_hunk && line.starts_with('+') {
            additions += 1;
        } else if in_hunk && line.starts_with('-') {
            deletions += 1;
        }
    }
    (additions, deletions)
}

impl PullFile {
    pub fn needs_patch(&self) -> bool {
        self.unavailable
            || changed_lines(&self.patch, self.pages.as_ref()) != (self.additions, self.deletions)
    }

    pub fn recover_patch(&mut self, patch: String, pages: Option<PatchPages>) {
        let counts = changed_lines(&patch, pages.as_ref());
        if self.unavailable && (counts != (0, 0) || patch.contains("Binary files ")) {
            (self.additions, self.deletions) = counts;
            self.unavailable = false;
        }
        if !self.unavailable
            && counts == (self.additions, self.deletions)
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
            unavailable: false,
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
    storage: PullStorage,
    missing: Vec<ChangedFile>,
    repository: String,
    start: String,
    head: String,
}

enum PullStorage {
    Checkout {
        path: PathBuf,
        fetched: Option<(tempfile::TempDir, git::ReviewObjects)>,
    },
    Cache(tempfile::TempDir),
}

fn validate_revisions(base: &str, head: &str, merge_base: Option<&str>) -> Result<(), String> {
    if [base, head]
        .into_iter()
        .chain(merge_base)
        .any(|sha| sha.len() != 40 || !sha.bytes().all(|byte| byte.is_ascii_hexdigit()))
    {
        return Err("The pull request revision is invalid.".into());
    }
    Ok(())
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
        validate_revisions(base, head, merge_base)?;
        let mut comparison = PullComparison {
            missing: Vec::new(),
            storage: PullStorage::Checkout {
                path: checkout.clone(),
                fetched: None,
            },
            repository: repository.to_owned(),
            start: merge_base.unwrap_or(base).to_owned(),
            head: head.to_owned(),
        };
        match read {
            PullRead::Open { fetch, commits } => {
                let missing: Vec<_> = [comparison.start.as_str(), head]
                    .into_iter()
                    .filter(|commit| !git::has_pull_commit(&checkout, commit, None))
                    .collect();
                if !missing.is_empty() {
                    // Keep the checkout a read-only alternate. A Git fetch has no byte limit.
                    let number =
                        fetch.ok_or("The pull request commits are not in the checkout.")?;
                    let (storage, objects) = Self::temporary_review_objects(&checkout)?;
                    git::fetch_pull_objects(&checkout, &remote.name, number, &missing, &objects)?;
                    comparison.storage = PullStorage::Checkout {
                        path: checkout,
                        fetched: Some((storage, objects)),
                    };
                }
                if merge_base.is_none() {
                    comparison.find_baseline(base, commits)?;
                }
            }
            PullRead::File { status } => {
                if (status != 'A'
                    && (merge_base.is_none()
                        || !git::has_pull_commit(&checkout, &comparison.start, None)))
                    || (status != 'D' && !git::has_pull_commit(&checkout, head, None))
                {
                    return Err("The pull request commits are not in the checkout.".into());
                }
            }
        }
        Ok(comparison)
    }
}

impl PullComparison {
    pub fn fetch(
        repository: &str,
        number: u32,
        [base, head]: [&str; 2],
        merge_base: Option<&str>,
        commits: usize,
        token: Option<&str>,
        on_paths: impl FnOnce(Vec<String>),
    ) -> Result<Self, String> {
        validate_revisions(base, head, merge_base)?;
        if !project_sources::valid_full_name(repository) {
            return Err("The GitHub repository name is invalid.".into());
        }
        let cache = crate::patches::review_directory().map_err(|error| error.to_string())?;
        let mut comparison = Self {
            missing: Vec::new(),
            storage: PullStorage::Cache(cache),
            repository: repository.to_owned(),
            start: merge_base.unwrap_or(base).to_owned(),
            head: head.to_owned(),
        };
        comparison.git(&["init", "--bare", "--template=", "--object-format=sha1"])?;
        // The normal case only needs the two endpoint trees. If GitHub
        // couldn't establish the baseline, get the commit graph first.
        let options: &[&str] = if merge_base.is_some() {
            &["--filter=blob:none", "--depth=1"]
        } else {
            &["--filter=tree:0"]
        };
        let fetch =
            |target: &str| comparison.fetch_objects(options, &[&comparison.start, target], token);
        if fetch(head).is_err() {
            fetch(&format!("refs/pull/{number}/head"))?;
        }
        for sha in [comparison.start.as_str(), head] {
            if comparison.git(&["cat-file", "-t", sha])? != b"commit\n" {
                return Err("The requested pull request commits are unavailable.".into());
            }
        }
        if merge_base.is_none() {
            comparison.find_baseline(base, commits)?;
            comparison.fetch_objects(
                &["--filter=blob:none", "--depth=1", "--refetch"],
                &[&comparison.start, head],
                token,
            )?;
        }
        let entries = git::pull_entries(comparison.directory(), &comparison.start, head)?;
        on_paths(
            entries
                .iter()
                .map(|entry| entry.file.path.clone())
                .collect(),
        );
        let blobs: BTreeSet<_> = entries
            .iter()
            .flat_map(|entry| entry.blobs.iter().map(String::as_str))
            .collect();
        let mut missing = HashSet::new();
        // Keep refspecs below the Windows command line limit. If upload-pack
        // rejects an object, retry the rest without losing the entire batch.
        for batch in blobs.into_iter().collect::<Vec<_>>().chunks(256) {
            let mut ids = batch.to_vec();
            while !ids.is_empty() {
                let Err(error) = comparison.fetch_objects(&[], &ids, token) else {
                    break;
                };
                let Some(index) = ids.iter().position(|id| error.contains(*id)) else {
                    missing.extend(ids.into_iter().map(str::to_owned));
                    break;
                };
                missing.insert(ids.swap_remove(index).to_owned());
            }
        }
        comparison.missing = entries
            .into_iter()
            .filter(|entry| entry.blobs.iter().any(|id| missing.contains(id)))
            .map(|entry| entry.file)
            .collect();
        Ok(comparison)
    }

    fn fetch_objects(
        &self,
        options: &[&str],
        ids: &[&str],
        token: Option<&str>,
    ) -> Result<(), String> {
        let url = format!("https://github.com/{}.git", self.repository);
        let mut args = vec![
            "-c",
            "http.followRedirects=false",
            "fetch",
            "--no-tags",
            "--no-write-fetch-head",
            "--no-recurse-submodules",
            "--no-auto-maintenance",
        ];
        args.extend_from_slice(options);
        args.extend(["--", &url]);
        args.extend_from_slice(ids);
        git::git_with_objects(
            self.directory(),
            &args,
            &[],
            Some(git::ObjectSource::PullCache(token)),
        )?;
        Ok(())
    }

    fn directory(&self) -> &Path {
        match &self.storage {
            PullStorage::Checkout { path, .. } => path,
            PullStorage::Cache(cache) => cache.path(),
        }
    }

    fn source(&self) -> git::ObjectSource<'_> {
        match &self.storage {
            PullStorage::Checkout { fetched, .. } => {
                git::ObjectSource::Pull(fetched.as_ref().map(|(_, objects)| objects))
            }
            PullStorage::Cache(_) => git::ObjectSource::PullCache(None),
        }
    }

    fn git(&self, args: &[&str]) -> Result<Vec<u8>, String> {
        git::git_with_objects(self.directory(), args, &[], Some(self.source()))
    }

    fn find_baseline(&mut self, base: &str, commits: usize) -> Result<(), String> {
        // An empty binary patch cannot tell whether the base absorbed
        // part of the PR. Verify the commit range as well as the files.
        let count = self.git(&["rev-list", "--count", &format!("{base}..{}", self.head)])?;
        if String::from_utf8_lossy(&count).trim_end() != commits.to_string() {
            return Err("The comparison does not include the reviewed commits.".into());
        }
        let output = self.git(&["merge-base", "--all", base, &self.head])?;
        let sha = String::from_utf8_lossy(&output);
        if sha.lines().count() != 1 {
            return Err("The pull request has no unique comparison base.".into());
        }
        self.start = sha.trim_end().to_owned();
        Ok(())
    }

    pub fn has_fetched_objects(&self) -> bool {
        !matches!(self.storage, PullStorage::Checkout { fetched: None, .. })
    }

    pub fn matches(
        &self,
        checkout: &Path,
        repository: &str,
        start: Option<&str>,
        head: &str,
    ) -> bool {
        let same_source = match &self.storage {
            PullStorage::Checkout { path, .. } => path == checkout,
            PullStorage::Cache(_) => checkout.as_os_str().is_empty(),
        };
        same_source
            && self.repository.eq_ignore_ascii_case(repository)
            && Some(self.start.as_str()) == start
            && self.head == head
    }

    pub fn start(&self) -> &str {
        &self.start
    }

    pub fn files(&self) -> Result<Vec<ChangedFile>, String> {
        git::compare_available_commits(
            self.directory(),
            &self.start,
            &self.head,
            Some(self.source()),
            &self.missing,
            |_| {},
        )
    }

    /// Keep GitHub's paths, order and line coordinates. A prefix can have
    /// the right line counts and still be missing part of the last line.
    pub fn recover_files(&self, files: &mut Vec<PullFile>, expected: usize) -> Result<(), String> {
        let local = self.files()?;
        let mismatch = "The Git comparison does not match the pull request.";
        if local.len() + self.missing.len() != expected
            || local
                .iter()
                .any(|file| file.path_bytes.is_some() || file.previous_path_bytes.is_some())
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
                // Git renders a type change as two patches. GitHub reports
                // the same path as one modified file.
                let type_change = file.status == 'T'
                    && original.status == 'M'
                    && original.previous_path.is_none()
                    && original.additions == file.additions
                    && original.deletions == file.deletions;
                if !type_change
                    && (!original.same_change(&file)
                        || !original.matches_patch(&file.patch, file.pages.as_ref()))
                {
                    return Err(mismatch.into());
                }
                matched += 1;
            }
            recovered.push((index, file));
        }
        for entry in &self.missing {
            if let Some(&index) = known.get(entry.path.as_str()) {
                // A missing blob does not invalidate a patch already supplied by GitHub.
                let original = &files[index];
                if original.status != entry.status || original.previous_path != entry.previous_path
                {
                    return Err(mismatch.into());
                }
                matched += 1;
            } else {
                recovered.push((
                    None,
                    PullFile {
                        path: entry.path.clone(),
                        previous_path: entry.previous_path.clone(),
                        status: entry.status,
                        patch: String::new(),
                        pages: None,
                        additions: 0,
                        deletions: 0,
                        unavailable: true,
                    },
                ));
            }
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
                self.directory(),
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
