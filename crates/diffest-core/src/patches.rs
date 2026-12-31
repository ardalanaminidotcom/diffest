//! Keep small diffs inline. Larger reviews share one temporary file, indexed
//! by complete rows so the desktop never has to request the entire patch.
use crate::{Application, ChangedFile};
use miniz_oxide::{deflate::compress_to_vec, inflate::decompress_to_vec_with_limit};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    io::{self, BufRead, Read, Seek, SeekFrom, Write},
    sync::{Arc, Mutex},
};

const PAGE_BYTES: usize = 64 * 1024;
const PAGE_ROWS: usize = 512;
const INLINE_BYTES: usize = 512 * 1024;

type Storage = Arc<Mutex<File>>;
pub(crate) type ActivePatches = Mutex<HashMap<String, PatchPages>>;

#[derive(Clone, Deserialize, Serialize)]
pub struct PatchPages {
    pub key: String,
    pub added: usize,
    pub removed: usize,
    pub rows: Vec<usize>,
    #[serde(default, rename = "longLines", skip_serializing_if = "Vec::is_empty")]
    long_lines: Vec<LongLine>,
    #[serde(skip)]
    source: Option<Arc<Source>>,
}

#[derive(Clone, Serialize, Deserialize)]
struct LongLine {
    start: usize,
    count: usize,
    number: usize,
    prefix: char,
}

struct Source {
    storage: Storage,
    pages: Vec<Page>,
}

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
struct Cursor {
    old: usize,
    new: usize,
    prefix: Option<u8>,
    continued: bool,
}

struct Page {
    offset: u64,
    stored: usize,
    original: usize,
    cursor: Cursor,
}

#[derive(Serialize)]
pub struct PatchPage {
    pub text: String,
    #[serde(flatten)]
    cursor: Cursor,
}

impl PatchPages {
    fn bytes(&self, index: usize) -> io::Result<(Vec<u8>, Cursor)> {
        let source = self
            .source
            .as_ref()
            .ok_or_else(|| io::Error::other("Patch unavailable"))?;
        let page = source
            .pages
            .get(index)
            .ok_or_else(|| io::Error::other("Invalid patch page"))?;
        let mut bytes = vec![0; page.stored];
        let mut file = source
            .storage
            .lock()
            .map_err(|_| io::Error::other("Patch storage unavailable"))?;
        file.seek(SeekFrom::Start(page.offset))?;
        file.read_exact(&mut bytes)?;
        drop(file);
        if page.stored < page.original {
            bytes = decompress_to_vec_with_limit(&bytes, page.original)
                .map_err(|_| io::Error::other("Cannot decompress patch page"))?;
        }
        Ok((bytes, page.cursor))
    }

    pub(crate) fn hash_into(&self, hash: &mut Sha256) -> Result<(), String> {
        for page in 0..self.rows.len() {
            let (bytes, _) = self.bytes(page).map_err(|error| error.to_string())?;
            hash.update(bytes);
        }
        Ok(())
    }

    pub fn read(&self, index: usize) -> Result<PatchPage, String> {
        let (bytes, cursor) = self.bytes(index).map_err(|e| e.to_string())?;
        Ok(PatchPage {
            text: String::from_utf8_lossy(&bytes).into_owned(),
            cursor,
        })
    }
}

pub(crate) fn patch_key(inline: &str, key: Option<&str>) -> String {
    key.map(str::to_owned)
        .unwrap_or_else(|| format!("{:x}", Sha256::digest(inline)))
}

impl ChangedFile {
    pub(crate) fn patch_key(&self) -> String {
        patch_key(&self.patch, self.pages.as_ref().map(|p| p.key.as_str()))
    }
}

impl Application {
    pub(crate) fn publish_patches<'a>(
        &self,
        files: impl Iterator<Item = &'a ChangedFile>,
    ) -> Result<(), String> {
        let pages = files
            .filter_map(|file| file.pages.as_ref())
            .map(|pages| (pages.key.clone(), pages.clone()))
            .collect();
        *self.patches.lock().map_err(|e| e.to_string())? = pages;
        Ok(())
    }

    pub fn read_patch_page(&self, key: &str, page: usize) -> Result<PatchPage, String> {
        let index = self.patches.lock().map_err(|e| e.to_string())?;
        let pages = index
            .get(key)
            .ok_or_else(|| "This review has changed. Reopen it to continue.".to_owned())?;
        pages.read(page)
    }

    pub fn active_pages(&self, key: &str) -> Result<PatchPages, String> {
        self.patches
            .lock()
            .map_err(|e| e.to_string())?
            .get(key)
            .cloned()
            .ok_or_else(|| "This review has changed. Reopen it to continue.".to_owned())
    }
}

#[derive(Default)]
pub struct PatchStore {
    storage: Option<Storage>,
    inline: usize,
    initial_free: Option<u64>,
    checked_bytes: u64,
    skip_compression: u8,
}

#[cfg(unix)]
fn available_space(file: &File) -> io::Result<u64> {
    let stats = rustix::fs::fstatvfs(file)?;
    let unit = if stats.f_frsize == 0 { stats.f_bsize } else { stats.f_frsize };
    Ok(stats.f_bavail.saturating_mul(unit))
}

#[cfg(windows)]
fn available_space(_: &File) -> io::Result<u64> {
    use std::{os::windows::ffi::OsStrExt, ptr::null_mut};
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let path: Vec<u16> = std::env::temp_dir()
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect();
    let mut free = 0;
    // SAFETY: path is NUL-terminated and free is writable for the duration of the call.
    let ok = unsafe { GetDiskFreeSpaceExW(path.as_ptr(), &mut free, null_mut(), null_mut()) };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(free)
}

impl PatchStore {
    fn backing_file(&mut self) -> io::Result<std::sync::MutexGuard<'_, File>> {
        if self.storage.is_none() {
            self.storage = Some(Arc::new(Mutex::new(tempfile::tempfile()?)));
        }
        self.storage
            .as_ref()
            .unwrap()
            .lock()
            .map_err(|_| io::Error::other("Patch storage unavailable"))
    }

    // Budget the shared file across all paths. Reserve 10% of the initial free
    // space (at least a page) and recheck other writers' usage every 4 MiB.
    fn check_space(&mut self, bytes: u64) -> io::Result<()> {
        if self.checked_bytes < bytes {
            let file = self.backing_file()?;
            let free = available_space(&file)?;
            let used = file.metadata()?.len();
            drop(file);
            let initial = *self.initial_free.get_or_insert(free);
            let remaining = initial.saturating_sub(used).min(free);
            let reserve = (initial / 10).max(PAGE_BYTES as u64);
            self.checked_bytes = remaining.saturating_sub(reserve).min(4 * 1024 * 1024);
        }
        self.checked_bytes = self.checked_bytes.checked_sub(bytes).ok_or_else(|| {
            io::Error::other("Low temporary disk space. Free some space and reopen the review.")
        })?;
        Ok(())
    }

    fn append(&mut self, data: &[u8], cursor: Cursor) -> io::Result<Page> {
        // Keep pages independently seekable. On poorly compressible data,
        // sample once every 16 pages instead of spending CPU on every page.
        let original = data.len();
        let compressed = if original < 1024 {
            None
        } else if self.skip_compression > 0 {
            self.skip_compression -= 1;
            None
        } else {
            let bytes = compress_to_vec(data, 1);
            if bytes.len() * 4 > original * 3 {
                self.skip_compression = 15;
            }
            Some(bytes)
        };
        let data = compressed
            .as_deref()
            .filter(|b| b.len() < original)
            .unwrap_or(data);
        self.check_space(data.len() as u64)?;
        let mut file = self.backing_file()?;
        let offset = file.seek(SeekFrom::End(0))?;
        file.write_all(data)?;
        Ok(Page {
            offset,
            stored: data.len(),
            original,
            cursor,
        })
    }

    // One raw record can have two unified patches when Git changes a file's type.
    // Leave the next header in 'line' for the next record.
    pub(crate) fn read(
        &mut self,
        input: &mut impl BufRead,
        line: &mut Vec<u8>,
        mut headers: Option<usize>,
    ) -> io::Result<(Vec<u8>, Option<PatchPages>)> {
        let mut pages = Vec::new();
        let mut summary = PatchPages {
            key: String::new(),
            added: 0,
            removed: 0,
            rows: Vec::new(),
            long_lines: Vec::new(),
            source: None,
        };
        let mut bytes = Vec::new();
        let mut header = Vec::new();
        let mut hash = Sha256::new();
        // Match the text stored by inline reviews. Worktree fingerprints still
        // use the original bytes from the backing file.
        let mut hash_page = |data: &[u8]| hash.update(String::from_utf8_lossy(data).as_bytes());
        let mut cursor = Cursor::default();
        let mut start = cursor;
        let mut rows = 0;
        let mut fragment = false;
        let mut body = false;
        loop {
            if line.is_empty() {
                if input.take(PAGE_BYTES as u64).read_until(b'\n', line)? == 0 {
                    break;
                }
                // Do not split a UTF-8 code point across pages, even in a minified file.
                for _ in 0..3 {
                    if line.ends_with(b"\n")
                        || !matches!(input.fill_buf()?.first(), Some(0x80..=0xbf))
                    {
                        break;
                    }
                    line.push(input.fill_buf()?[0]);
                    input.consume(1);
                }
            }
            if !cursor.continued && line.starts_with(b"diff --git ") {
                if let Some(count) = &mut headers {
                    if *count == 0 {
                        break;
                    }
                    *count -= 1;
                }
                cursor = Cursor::default();
            }
            let wide = cursor.continued || !line.ends_with(b"\n") && line.len() >= PAGE_BYTES;
            if rows > 0
                && (fragment || wide || rows >= PAGE_ROWS || bytes.len() + line.len() > PAGE_BYTES)
            {
                hash_page(&bytes);
                pages.push(self.append(&bytes, start)?);
                summary.rows.push(if body { rows } else { 0 });
                body = false;
                bytes.clear();
                rows = 0;
                start = cursor;
            }
            fragment = wide;
            if cursor.continued
                && let Some(long) = summary.long_lines.last_mut()
                && long.start + long.count == pages.len()
            {
                long.count += 1;
            }
            let hunk = !cursor.continued && line.starts_with(b"@@ ");
            if !cursor.continued {
                if hunk {
                    let mut fields = line.split(|&byte| byte == b' ').skip(1);
                    cursor.old = line_number(fields.next());
                    cursor.new = line_number(fields.next());
                    cursor.prefix = Some(b' ');
                } else if cursor.prefix.is_some() {
                    cursor.prefix = line.first().copied();
                    if wide && let Some(prefix @ (b'+' | b'-' | b' ')) = cursor.prefix {
                        summary.long_lines.push(LongLine {
                            start: pages.len(),
                            count: 1,
                            number: if prefix == b'-' {
                                cursor.old
                            } else {
                                cursor.new
                            },
                            prefix: prefix as char,
                        });
                    }
                    match cursor.prefix {
                        Some(b'+') => summary.added += 1,
                        Some(b'-') => summary.removed += 1,
                        _ => {}
                    }
                } else if [b"index ".as_slice(), b"old mode ", b"new mode "]
                    .iter()
                    .any(|prefix| line.starts_with(prefix))
                {
                    header.extend_from_slice(line);
                }
            }
            body |= !hunk && cursor.prefix.is_some();
            cursor.continued = !line.ends_with(b"\n");
            if !cursor.continued && !hunk {
                cursor.old += usize::from(matches!(cursor.prefix, Some(b'-' | b' ')));
                cursor.new += usize::from(matches!(cursor.prefix, Some(b'+' | b' ')));
            }
            bytes.extend_from_slice(line);
            rows += 1;
            line.clear();
        }
        if headers.is_some_and(|count| count > 0) {
            return Err(io::Error::other("Missing patch in Git diff"));
        }
        if pages.is_empty()
            && (self.inline + bytes.len() <= INLINE_BYTES || summary.added + summary.removed == 0)
        {
            self.inline += bytes.len();
            return Ok((bytes, None));
        }
        hash_page(&bytes);
        pages.push(self.append(&bytes, start)?);
        summary.rows.push(rows);
        summary.key = format!("{:x}", hash.finalize());
        summary.source = Some(Arc::new(Source {
            storage: self.storage.clone().unwrap(),
            pages,
        }));
        Ok((header, Some(summary)))
    }
}

fn line_number(range: Option<&[u8]>) -> usize {
    range
        .and_then(|field| field.get(1..))
        .and_then(|field| field.split(|&byte| byte == b',').next())
        .and_then(|number| std::str::from_utf8(number).ok()?.parse().ok())
        .unwrap_or_default()
}

// A saved review must remain readable after a force-push. Store each page
// separately so neither a SQLite value nor a query has to hold a whole diff.
pub(crate) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS commit_review_pages (
        review_id INTEGER NOT NULL,
        file_index INTEGER NOT NULL,
        page INTEGER NOT NULL,
        summary TEXT,
        cursor TEXT NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (review_id, file_index, page),
        FOREIGN KEY (review_id, file_index)
            REFERENCES commit_review_files(review_id, file_index) ON DELETE CASCADE
    ) WITHOUT ROWID;";

fn storage_error(error: impl std::error::Error + Send + Sync + 'static) -> rusqlite::Error {
    rusqlite::Error::ToSqlConversionFailure(Box::new(error))
}

impl PatchPages {
    pub(crate) fn save(
        &self,
        db: &rusqlite::Connection,
        id: i64,
        file: usize,
    ) -> rusqlite::Result<()> {
        let mut insert =
            db.prepare_cached("INSERT INTO commit_review_pages VALUES (?1, ?2, ?3, ?4, ?5, ?6)")?;
        let mut summary = Some(serde_json::to_string(self).map_err(storage_error)?);
        for page in 0..self.rows.len() {
            let (bytes, cursor) = self.bytes(page).map_err(storage_error)?;
            insert.execute(rusqlite::params![
                id,
                file,
                page,
                summary.take(),
                serde_json::to_string(&cursor).map_err(storage_error)?,
                bytes
            ])?;
        }
        Ok(())
    }
}

impl PatchStore {
    pub(crate) fn restore(
        &mut self,
        db: &rusqlite::Connection,
        id: i64,
        file: usize,
        summary: &str,
    ) -> rusqlite::Result<PatchPages> {
        let mut index: PatchPages = serde_json::from_str(summary).map_err(storage_error)?;
        let mut query = db.prepare_cached(
            "SELECT cursor, data FROM commit_review_pages
            WHERE review_id = ?1 AND file_index = ?2 ORDER BY page",
        )?;
        let mut rows = query.query((id, file))?;
        let mut pages = Vec::new();
        while let Some(row) = rows.next()? {
            let cursor = serde_json::from_str(row.get_ref(0)?.as_str()?).map_err(storage_error)?;
            pages.push(
                self.append(row.get_ref(1)?.as_blob()?, cursor)
                    .map_err(storage_error)?,
            );
        }
        if pages.is_empty() || pages.len() != index.rows.len() {
            return Err(rusqlite::Error::InvalidQuery);
        }
        index.source = Some(Arc::new(Source {
            storage: self.storage.clone().unwrap(),
            pages,
        }));
        Ok(index)
    }
}

pub(crate) fn review_directory() -> io::Result<tempfile::TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("diffest-review-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    builder.tempdir()
}

/// Remote pulls can omit hunks even when both pinned versions are available.
/// Only fixed filenames are passed to Git, regardless of the pull's paths.
pub struct PullFilePair(tempfile::TempDir);

impl PullFilePair {
    pub fn new() -> io::Result<Self> {
        let pair = Self(review_directory()?);
        File::create(pair.before())?;
        File::create(pair.after())?;
        Ok(pair)
    }

    pub fn before(&self) -> std::path::PathBuf {
        self.0.path().join("before")
    }
    pub fn after(&self) -> std::path::PathBuf {
        self.0.path().join("after")
    }
}

impl PatchStore {
    pub fn compare_pair(
        &mut self,
        pair: &PullFilePair,
        remaining: &mut u64,
    ) -> Result<(String, Option<PatchPages>), String> {
        self.compare_download(
            pair.0.path(),
            &[
                "diff",
                "--no-index",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--no-renames",
                "--",
                "before",
                "after",
            ],
            None,
            remaining,
        )
    }

    pub(crate) fn compare_pinned_pair(
        &mut self,
        directory: &std::path::Path,
        entry: &crate::git::PullEntry,
        pair: &PullFilePair,
        remaining: &mut u64,
    ) -> Result<(String, Option<PatchPages>), String> {
        use crate::git::{self, ObjectSource};
        let source = Some(ObjectSource::PullCache(None));
        for (blob, path) in entry
            .blob_pair()
            .into_iter()
            .zip([pair.before(), pair.after()])
        {
            let Some(expected) = blob else { continue };
            let id = git::git_with_objects(
                directory,
                &["hash-object", "-w", "--no-filters", "--"],
                &[path.as_os_str()],
                source,
            )?;
            if id.trim_ascii_end() != expected.as_bytes() {
                return Err("The downloaded blob does not match the reviewed file.".into());
            }
        }
        // Diff the original modes and object IDs, including symlinks, without
        // creating symlinks or following them on the local filesystem.
        let [before, after] = git::pull_patch_trees(directory, std::slice::from_ref(entry))?;
        self.compare_download(
            directory,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--find-renames",
                &before,
                &after,
                "--",
            ],
            source,
            remaining,
        )
    }

    fn compare_download(
        &mut self,
        directory: &std::path::Path,
        args: &[&str],
        source: Option<crate::git::ObjectSource<'_>>,
        remaining: &mut u64,
    ) -> Result<(String, Option<PatchPages>), String> {
        let inline = self.inline;
        let offset = self
            .backing_file()
            .and_then(|mut file| file.seek(SeekFrom::End(0)))
            .map_err(|error| error.to_string())?;
        let mut result = None;
        let status = crate::git::stream_git(directory, args, source, |stdout| {
            let limit = remaining.saturating_add(1);
            let mut input = stdout.take(limit);
            let diff = self.index(io::BufReader::new(&mut input));
            let consumed = limit - input.limit();
            if consumed > *remaining {
                *remaining = 0;
                return Err("The remaining patch needs an explicit download.".into());
            }
            *remaining -= consumed;
            result = Some(diff?);
            Ok(())
        });
        if let Err(error) = status {
            // Discard every partial page from this attempt, preserving earlier files.
            self.inline = inline;
            self.backing_file()
                .and_then(|file| file.set_len(offset))
                .map_err(|error| error.to_string())?;
            return Err(error);
        }
        result.ok_or_else(|| "No file comparison available".to_owned())
    }

    pub fn index(
        &mut self,
        mut patch: impl BufRead,
    ) -> Result<(String, Option<PatchPages>), String> {
        let (bytes, pages) = self
            .read(&mut patch, &mut Vec::new(), None)
            .map_err(|e| e.to_string())?;
        let text = if pages.is_some() {
            String::new()
        } else {
            String::from_utf8_lossy(&bytes).into_owned()
        };
        Ok((text, pages))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temporary_space_is_shared_across_files_and_checked_before_writing() {
        let mut store = PatchStore {
            inline: INLINE_BYTES,
            initial_free: Some(PAGE_BYTES as u64 + 1000),
            ..PatchStore::default()
        };
        let mut patch = b"@@ -0,0 +1 @@\n+".to_vec();
        patch.resize(599, b'x');
        patch.push(b'\n');
        let (_, first) = store.index(patch.as_slice()).unwrap();
        let storage = Arc::downgrade(store.storage.as_ref().unwrap());
        let error = store.index(patch.as_slice()).err().unwrap();
        assert!(error.contains("Low temporary disk space"));
        assert_eq!(store.backing_file().unwrap().metadata().unwrap().len(), 600);
        drop(first);
        drop(store);
        assert!(storage.upgrade().is_none());
    }

    #[test]
    fn repeated_patch_text_stays_small_on_disk_and_seekable() {
        let mut store = PatchStore::default();
        let mut patch = b"@@ -0,0 +1,60000 @@\n".to_vec();
        patch.extend(b"+a normal text line\n".repeat(60_000));
        let (_, pages) = store.index(patch.as_slice()).unwrap();
        let pages = pages.unwrap();
        let stored = store.backing_file().unwrap().metadata().unwrap().len();
        assert!(stored < patch.len() as u64 / 10, "stored {stored} bytes");
        let mut end = patch.len();
        for index in (0..pages.rows.len()).rev() {
            let text = pages.read(index).unwrap().text;
            assert_eq!(text.as_bytes(), &patch[end - text.len()..end]);
            end -= text.len();
        }
        assert_eq!(end, 0);
    }

    #[test]
    fn interrupted_reconstruction_discards_only_its_own_pages() {
        let mut store = PatchStore::default();
        let first = b"original\n".repeat(600);
        let (_, pages) = store.index(first.as_slice()).unwrap();
        let before = store.backing_file().unwrap().metadata().unwrap().len();
        let pair = PullFilePair::new().unwrap();
        std::fs::write(pair.after(), b"added\n".repeat(10_000)).unwrap();
        let mut available = 32 * 1024;
        assert!(store.compare_pair(&pair, &mut available).is_err());
        assert_eq!(available, 0);
        let length = store.backing_file().unwrap().metadata().unwrap().len();
        assert_eq!(length, before);
        assert!(pages.unwrap().read(0).unwrap().text.starts_with("original\n"));
    }
}
