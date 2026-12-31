use crate::{
    Application, ChangedFile, FileDetails, FileRead, PatchPages, PatchStore, PullFilePair,
    file_details::tree_version, git, project_sources,
};
use serde::Serialize;
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    path::{Path, PathBuf},
};

#[derive(Clone, Serialize)]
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

    pub fn recover_patch(
        &mut self,
        pair: &PullFilePair,
        comparison: Option<&PullComparison>,
        store: &mut PatchStore,
        remaining: &mut u64,
    ) {
        let unknown_counts = self.unavailable && (self.additions, self.deletions) == (0, 0);
        let result = match comparison.and_then(|comparison| comparison.deferred_entry(self)) {
            Some((directory, entry)) => {
                store.compare_pinned_pair(directory, entry, pair, remaining)
            }
            // Without GitHub's counts or a pinned blob there is no evidence for a patch.
            None if unknown_counts => return,
            None => store.compare_pair(pair, remaining),
        };
        let Ok((patch, pages)) = result else {
            return;
        };
        let counts = changed_lines(&patch, pages.as_ref());
        if !unknown_counts && counts != (self.additions, self.deletions) {
            return;
        }
        if (!patch.is_empty() || pages.is_some()) && self.matches_patch(&patch, pages.as_ref()) {
            (self.additions, self.deletions) = counts;
            self.unavailable = false;
            self.patch = patch;
            self.pages = pages;
        }
    }

    // GitHub drops the final newline. If a changed line is the last thing we
    // have, its count alone cannot prove the patch wasn't cut mid-line.
    fn ends_in_change(&self) -> bool {
        let last = self
            .pages
            .as_ref()
            .and_then(|pages| pages.read(pages.rows.len().checked_sub(1)?).ok());
        let text = last
            .as_ref()
            .map_or(self.patch.as_str(), |page| page.text.as_str());
        text.lines()
            .next_back()
            .is_some_and(|line| line.starts_with(['+', '-']))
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

    fn same_entry(&self, other: &Self) -> bool {
        self.path == other.path
            && self.previous_path == other.previous_path
            && (self.status == other.status || (self.status == 'M' && other.status == 'T'))
    }

    pub fn same_change(&self, other: &Self) -> bool {
        self.same_entry(other)
            && self.additions == other.additions
            && self.deletions == other.deletions
    }

    fn pending(entry: &ChangedFile) -> Self {
        Self {
            path: entry.path.clone(),
            previous_path: entry.previous_path.clone(),
            status: entry.status,
            patch: String::new(),
            pages: None,
            additions: 0,
            deletions: 0,
            unavailable: true,
        }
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

#[derive(serde::Deserialize)]
pub struct PullTreeEntry {
    pub path: String,
    pub mode: String,
    pub sha: String,
    pub size: Option<u64>,
}

pub enum PullBlobs<'a> {
    Automatic {
        /// Complete, size-checked recursive listings for the pinned endpoints.
        trees: &'a [Vec<PullTreeEntry>; 2],
        remaining: &'a mut u64,
        per_file: u64,
    },
    Requested,
}

impl PullBlobs<'_> {
    fn reserve(&mut self, entry: &git::PullEntry, sizes: &HashMap<&str, u64>) -> bool {
        let Self::Automatic {
            remaining,
            per_file,
            ..
        } = self
        else {
            return true;
        };
        // Charge both versions for each path before deduplication. Reused
        // blobs still cost Git work for each copy in the diff.
        let Some(bytes) = entry
            .blobs()
            .try_fold(0_u64, |sum, id| sum.checked_add(*sizes.get(id)?))
        else {
            return false;
        };
        if bytes > *per_file || bytes > **remaining {
            return false;
        }
        **remaining -= bytes;
        true
    }
}

pub struct PullComparison {
    storage: PullStorage,
    missing: HashMap<String, git::PullEntry>,
    // Regular additions and deletions only. A missing size still permits a rename.
    rename_candidates: HashMap<String, Option<u64>>,
    patch_trees: Option<[String; 2]>,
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
        let mut comparison = PullComparison::new(
            PullStorage::Checkout {
                path: checkout.clone(),
                fetched: None,
            },
            repository,
            [base, head],
            merge_base,
        )?;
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
    fn new(
        storage: PullStorage,
        repository: &str,
        [base, head]: [&str; 2],
        merge_base: Option<&str>,
    ) -> Result<Self, String> {
        if [base, head]
            .into_iter()
            .chain(merge_base)
            .any(|sha| sha.len() != 40 || !sha.bytes().all(|byte| byte.is_ascii_hexdigit()))
        {
            return Err("The pull request revision is invalid.".into());
        }
        Ok(Self {
            storage,
            missing: HashMap::new(),
            rename_candidates: HashMap::new(),
            patch_trees: None,
            repository: repository.to_owned(),
            start: merge_base.unwrap_or(base).to_owned(),
            head: head.to_owned(),
        })
    }

    /// Skip the tree fetch when even the shortest possible raw records
    /// would overflow the automatic read. The stream still checks actual bytes.
    pub fn can_index_automatically(changed_files: usize) -> bool {
        // --raw -z with two full SHA-1 IDs and a one-byte path.
        const MIN_RECORD_BYTES: usize = 101;
        changed_files <= git::GIT_OUTPUT_LIMIT / MIN_RECORD_BYTES
    }

    pub fn fetch(
        repository: &str,
        number: u32,
        [base, head]: [&str; 2],
        merge_base: Option<&str>,
        commits: usize,
        token: Option<&str>,
        mut blobs: PullBlobs<'_>,
        on_paths: impl FnOnce(Vec<PullFile>),
    ) -> Result<Self, String> {
        if !project_sources::valid_full_name(repository) {
            return Err("The GitHub repository name is invalid.".into());
        }
        let cache = crate::patches::review_directory().map_err(|error| error.to_string())?;
        let mut comparison = Self::new(
            PullStorage::Cache(cache),
            repository,
            [base, head],
            merge_base,
        )?;
        comparison.git(&["init", "--bare", "--template=", "--object-format=sha1"])?;
        // Automatic opens need only the two commits. Walking history or
        // downloading every reachable tree requires Load missing changes.
        let options: &[&str] = match (&blobs, merge_base) {
            (PullBlobs::Automatic { .. }, None) => {
                return Err("Finding the comparison base needs an explicit download.".into());
            }
            (PullBlobs::Automatic { .. }, Some(_)) => &["--filter=tree:0", "--depth=1"],
            (PullBlobs::Requested, Some(_)) => &["--filter=blob:none", "--depth=1"],
            (PullBlobs::Requested, None) => &["--filter=tree:0"],
        };
        let fetch =
            |target: &str| comparison.fetch_objects(options, &[&comparison.start, target], token);
        if fetch(head).is_err() {
            fetch(&format!("refs/pull/{number}/head"))?;
        }
        let mut sizes = HashMap::new();
        if let PullBlobs::Automatic { trees, .. } = &blobs {
            // Read only the tree ID from each commit, before any trees exist locally.
            let root = |sha: &str| -> Result<String, String> {
                let id = comparison.git(&["log", "--no-walk", "--format=%T", sha, "--"])?;
                Ok(String::from_utf8_lossy(&id).trim_end().to_owned())
            };
            git::write_pull_trees(
                comparison.directory(),
                trees,
                [&root(&comparison.start)?, &root(head)?],
            )?;
            sizes.extend(
                trees
                    .iter()
                    .flatten()
                    .filter_map(|entry| Some((entry.sha.as_str(), entry.size?))),
            );
        } else {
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
        }
        let mut entries = git::pull_entries(
            comparison.directory(),
            &comparison.start,
            head,
            matches!(blobs, PullBlobs::Automatic { .. }),
        )?;
        on_paths(
            entries
                .iter()
                .map(|entry| PullFile::pending(&entry.file))
                .collect(),
        );
        comparison.missing.extend(
            entries
                .extract_if(.., |entry| !blobs.reserve(entry, &sizes))
                .map(|entry| (entry.file.path.clone(), entry)),
        );
        let blob_ids: BTreeSet<_> = entries.iter().flat_map(git::PullEntry::blobs).collect();
        let mut missing = HashSet::new();
        // Keep refspecs below the Windows command line limit. If upload-pack
        // rejects an object, retry the rest without losing the entire batch.
        for batch in blob_ids.into_iter().collect::<Vec<_>>().chunks(256) {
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
        comparison.missing.extend(
            entries
                .extract_if(.., |entry| entry.blobs().any(|id| missing.contains(id)))
                .map(|entry| (entry.file.path.clone(), entry)),
        );
        if !comparison.missing.is_empty() {
            comparison.patch_trees = Some(git::pull_patch_trees(comparison.directory(), &entries)?);
            let candidates = entries
                .iter()
                .chain(comparison.missing.values())
                .filter_map(|entry| Some((&entry.file, entry.rename_blob()?)));
            if ['A', 'D']
                .into_iter()
                .all(|status| candidates.clone().any(|(file, _)| file.status == status))
            {
                comparison.rename_candidates = candidates
                    .map(|(file, id)| (file.path.clone(), sizes.get(id).copied()))
                    .collect();
            }
        }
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
        checkout: Option<&Path>,
        repository: &str,
        start: Option<&str>,
        head: &str,
    ) -> bool {
        let same_source = match &self.storage {
            PullStorage::Checkout { path, .. } => Some(path.as_path()) == checkout,
            PullStorage::Cache(_) => checkout.is_none(),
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
        let (start, end) = match &self.patch_trees {
            Some([start, end]) => (start, end),
            None => (&self.start, &self.head),
        };
        git::compare_commits(self.directory(), start, end, Some(self.source()), |_| {})
    }

    /// Keep GitHub's paths, order and line coordinates. A prefix can have
    /// the right line counts and still be missing part of the last line.
    pub fn recover_files(&self, files: &mut Vec<PullFile>, expected: usize) -> Result<(), String> {
        let local = self.files()?;
        let mismatch = "The Git comparison does not match the pull request.";
        if local
            .iter()
            .chain(self.missing.values().map(|entry| &entry.file))
            .any(|file| file.path_bytes.is_some() || file.previous_path_bytes.is_some())
        {
            return Err(mismatch.into());
        }
        let mut changes: BTreeMap<_, _> = local
            .into_iter()
            .map(PullFile::from_git)
            .chain(
                self.missing
                    .values()
                    .map(|entry| PullFile::pending(&entry.file)),
            )
            .map(|file| (file.path.clone(), file))
            .collect();
        let mut recovered = Vec::with_capacity(changes.len());
        for original in files.iter() {
            let mut file = changes.remove(&original.path).ok_or(mismatch)?;
            // Without both blobs Git cannot score a rename with edits. Use
            // the PR's pairing only if both paths match the pinned trees.
            if original.status == 'R' && file.status == 'A' {
                let previous = original.previous_path.as_ref().ok_or(mismatch)?;
                let removed = changes.remove(previous).ok_or(mismatch)?;
                if removed.status != 'D' || !(removed.unavailable || file.unavailable) {
                    return Err(mismatch.into());
                }
                file.status = 'R';
                file.previous_path = Some(removed.path);
                file.unavailable = true;
            }
            if file.unavailable {
                if !original.same_entry(&file) {
                    return Err(mismatch.into());
                }
                file = original.clone();
                if !file.needs_patch() && file.ends_in_change() {
                    file.unavailable = true;
                }
            } else if !original.same_change(&file)
                || !original.matches_patch(&file.patch, file.pages.as_ref())
            {
                return Err(mismatch.into());
            }
            recovered.push(file);
        }
        let total = recovered.len() + changes.len();
        if total < expected
            || (total > expected && !self.defer_unpaired_renames(&mut changes, total - expected))
        {
            return Err(mismatch.into());
        }
        recovered.extend(changes.into_values());
        *files = recovered;
        Ok(())
    }

    // A rename omitted by GitHub can be split when Git lacks either blob.
    // Leave ambiguous paths for Load missing changes, without discarding
    // independent patches or guessing which addition goes with which deletion.
    fn defer_unpaired_renames(
        &self,
        changes: &mut BTreeMap<String, PullFile>,
        excess: usize,
    ) -> bool {
        let sizes = |status, deferred_only| {
            changes
                .values()
                .filter(|file| file.status == status && (!deferred_only || file.unavailable))
                .filter_map(|file| self.rename_candidates.get(&file.path).copied())
                .collect::<BTreeSet<_>>()
        };
        let additions = sizes('A', false);
        let deletions = sizes('D', false);
        let deferred_additions = sizes('A', true);
        let deferred_deletions = sizes('D', true);
        let (mut added, mut deleted, mut deferred) = (0, 0, 0);
        changes.retain(|path, file| {
            let Some(size) = self.rename_candidates.get(path) else {
                return true;
            };
            let (count, opposite) = match (file.status, file.unavailable) {
                ('A', true) => (&mut added, &deletions),
                ('A', false) => (&mut added, &deferred_deletions),
                ('D', true) => (&mut deleted, &additions),
                ('D', false) => (&mut deleted, &deferred_additions),
                _ => return true,
            };
            if !could_be_rename(*size, opposite) {
                return true;
            }
            *count += 1;
            deferred += usize::from(file.unavailable);
            false
        });
        // Every extra entry needs a distinct pair and at least one missing blob.
        excess <= added.min(deleted).min(deferred)
    }

    fn deferred_entry(&self, file: &PullFile) -> Option<(&Path, &git::PullEntry)> {
        let entry = self.missing.get(&file.path)?;
        // An edited rename may still be a separate deletion and addition in
        // the tree index. Never use only one half as the entire comparison.
        (file.previous_path == entry.file.previous_path).then(|| (self.directory(), entry))
    }

    pub fn deferred_blobs(&self, file: &PullFile) -> Option<[Option<&str>; 2]> {
        self.deferred_entry(file)
            .map(|(_, entry)| entry.blob_pair())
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

// Git's default 50% similarity requires the smaller file to contain at
// least half as many bytes as the larger. Unknown sizes prove nothing.
fn could_be_rename(size: Option<u64>, opposite: &BTreeSet<Option<u64>>) -> bool {
    let Some(size) = size else {
        return !opposite.is_empty();
    };
    opposite.contains(&None)
        || opposite
            .range(Some(size.div_ceil(2))..=Some(size.saturating_mul(2)))
            .next()
            .is_some()
}
