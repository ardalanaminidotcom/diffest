use crate::git::{GITLINK_MODE, SYMLINK_MODE};
use crate::{Application, PatchSide, PatchVersion, git};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

// Keep the image payload sent through Tauri IPC bounded.
const PREVIEW_LIMIT: u64 = 16 * 1024 * 1024;
const DIFF_TEXT_LIMIT: u64 = 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum FileRead {
    Metadata,
    Preview,
    DiffText,
}

impl FileRead {
    pub fn limit(self) -> u64 {
        match self {
            Self::Metadata => 0,
            Self::Preview => PREVIEW_LIMIT,
            Self::DiffText => DIFF_TEXT_LIMIT,
        }
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum FileDetailsSource {
    Comparison {
        start: String,
        end: String,
        path: String,
        previous_path: Option<String>,
        path_bytes: Option<Vec<u8>>,
        previous_path_bytes: Option<Vec<u8>>,
        status: char,
    },
    Worktree {
        fingerprint: String,
        path: String,
        previous_path: Option<String>,
        path_bytes: Option<Vec<u8>>,
        previous_path_bytes: Option<Vec<u8>>,
    },
}

#[derive(Serialize)]
pub struct FileDetails {
    pub before: Option<FileVersionDetails>,
    pub after: Option<FileVersionDetails>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileVersionDetails {
    pub path: String,
    pub byte_size: Option<u64>,
    pub format: Option<&'static str>,
    pub preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl FileVersionDetails {
    pub fn from_content(path: &str, size: u64, bytes: Option<&[u8]>, read: FileRead) -> Self {
        version_details(path.as_bytes(), "", Some(size), bytes, read)
    }
}

impl Application {
    pub fn file_details(
        &self,
        checkout: &Path,
        source: FileDetailsSource,
    ) -> Result<FileDetails, String> {
        self.file_details_with_preview(checkout, source, true)
    }

    pub fn file_details_with_preview(
        &self,
        checkout: &Path,
        source: FileDetailsSource,
        include_preview: bool,
    ) -> Result<FileDetails, String> {
        let read = if include_preview {
            FileRead::Preview
        } else {
            FileRead::Metadata
        };
        self.read_file_versions(checkout, source, read)
    }

    pub fn file_details_with_text(
        &self,
        checkout: &Path,
        source: FileDetailsSource,
    ) -> Result<FileDetails, String> {
        self.read_file_versions(checkout, source, FileRead::DiffText)
    }

    pub fn read_file_versions(
        &self,
        checkout: &Path,
        source: FileDetailsSource,
        read: FileRead,
    ) -> Result<FileDetails, String> {
        let checkout = git::checkout_root(checkout)?;
        match source {
            FileDetailsSource::Comparison {
                start,
                end,
                path,
                previous_path,
                path_bytes,
                previous_path_bytes,
                status,
            } => {
                let path = path_bytes.as_deref().unwrap_or(path.as_bytes());
                let before_path = previous_path_bytes
                    .as_deref()
                    .or_else(|| previous_path.as_deref().map(str::as_bytes))
                    .unwrap_or(path);
                let snapshot = self
                    .active_snapshot
                    .lock()
                    .map_err(|error| error.to_string())?
                    .as_ref()
                    .filter(|snapshot| snapshot.checkout == checkout && snapshot.end == end)
                    .cloned();
                let legacy = snapshot
                    .is_none()
                    .then(|| self.review_objects(&checkout))
                    .transpose()?;
                let objects = snapshot
                    .as_ref()
                    .map(|snapshot| &snapshot.objects)
                    .or_else(|| legacy.as_ref().filter(|objects| {
                        matches!(objects, git::ReviewObjects::Snapshot { directory, .. } if directory.is_dir())
                    }));
                Ok(FileDetails {
                    before: (status != 'A')
                        .then(|| tree_version(&checkout, &start, before_path, None, read)),
                    after: (status != 'D')
                        .then(|| tree_version(&checkout, &end, path, objects, read)),
                })
            }
            FileDetailsSource::Worktree {
                fingerprint,
                path,
                previous_path,
                path_bytes,
                previous_path_bytes,
            } => {
                let path = path_bytes.as_deref().unwrap_or(path.as_bytes());
                let previous = previous_path_bytes
                    .as_deref()
                    .or_else(|| previous_path.as_deref().map(str::as_bytes));
                let paths = std::iter::once(path)
                    .chain(previous)
                    .map(git::os_path)
                    .collect::<Result<Vec<_>, _>>()?;
                let patch = git::uncommitted_patches_for(&checkout, &paths)?
                    .into_iter()
                    .find(|patch| patch.fingerprint == fingerprint)
                    .ok_or(
                        "The patch changed. Refresh uncommitted changes to inspect its details.",
                    )?;
                let path = patch.file.path_bytes();
                let before_path = patch.file.previous_path_bytes().unwrap_or(path);
                let before = patch.before.map(|version| {
                    object_version(
                        &checkout,
                        before_path,
                        &version.mode,
                        &version.object_id,
                        None,
                        read,
                    )
                });
                if patch.file.status == 'U' {
                    return Ok(FileDetails {
                        before,
                        after: working_version(&checkout, path, read),
                    });
                }
                Ok(FileDetails {
                    before,
                    after: patch.after.map(|version| match patch.side {
                        PatchSide::Staged => object_version(
                            &checkout,
                            path,
                            &version.mode,
                            &version.object_id,
                            None,
                            read,
                        ),
                        PatchSide::Unstaged if read == FileRead::DiffText => {
                            worktree_diff_version(&checkout, path, &version)
                        }
                        PatchSide::Unstaged => working_version(&checkout, path, read)
                            .unwrap_or_else(|| {
                                version_details(path, &version.mode, None, None, read)
                            }),
                    }),
                })
            }
        }
    }
}

pub(crate) fn tree_version(
    checkout: &Path,
    revision: &str,
    path: &[u8],
    objects: Option<&git::ReviewObjects>,
    read: FileRead,
) -> FileVersionDetails {
    let entry = git::resolve_tree(checkout, revision, objects).and_then(|tree| {
        git::git_with_objects(
            checkout,
            &["--literal-pathspecs", "ls-tree", "-z", &tree, "--"],
            &[git::os_path(path)?],
            objects,
        )
    });
    if let Ok(entry) = entry
        && let Some(tab) = entry.iter().position(|&byte| byte == b'\t')
        && entry[tab + 1..].strip_suffix(b"\0") == Some(path)
        && let Ok(header) = std::str::from_utf8(&entry[..tab])
    {
        let mut fields = header.split_whitespace();
        if let (Some(mode), Some(_), Some(object_id)) =
            (fields.next(), fields.next(), fields.next())
        {
            return object_version(checkout, path, mode, object_id, objects, read);
        }
    }
    version_details(path, "", None, None, read)
}

fn object_version(
    checkout: &Path,
    path: &[u8],
    mode: &str,
    object_id: &str,
    objects: Option<&git::ReviewObjects>,
    read: FileRead,
) -> FileVersionDetails {
    if mode == GITLINK_MODE {
        return version_details(path, mode, None, None, read);
    }
    let size = git::git_with_objects(checkout, &["cat-file", "-s", object_id], &[], objects)
        .ok()
        .and_then(|size| String::from_utf8_lossy(&size).trim().parse::<u64>().ok());
    let bytes = size
        .filter(|&size| read != FileRead::Metadata && size <= read.limit() && mode != SYMLINK_MODE)
        .and_then(|_| {
            git::git_with_objects(checkout, &["cat-file", "blob", object_id], &[], objects).ok()
        });
    version_details(path, mode, size, bytes.as_deref(), read)
}

fn worktree_diff_version(
    checkout: &Path,
    path: &[u8],
    version: &PatchVersion,
) -> FileVersionDetails {
    let read = FileRead::DiffText;
    let context = || {
        let (_, metadata) = working_file(checkout, path)?;
        if !metadata.is_file() || metadata.len() > read.limit() {
            return None;
        }
        // Let Git apply its built-in clean conversions and check the full postimage
        // hash. The temporary object store leaves the reviewed repository untouched.
        let scratch = tempfile::tempdir().ok()?;
        let objects = git::ReviewObjects::Snapshot {
            directory: scratch.path().to_owned(),
            alternate: String::new(),
        };
        let id = git::store_worktree_blob(checkout, git::os_path(path).ok()?, &objects).ok()?;
        if id != version.object_id {
            return None;
        }
        Some(object_version(
            checkout,
            path,
            &version.mode,
            &id,
            Some(&objects),
            read,
        ))
    };
    context().unwrap_or_else(|| version_details(path, &version.mode, None, None, read))
}

fn working_file(checkout: &Path, path: &[u8]) -> Option<(PathBuf, fs::Metadata)> {
    let file = checkout.join(git::os_path(path).ok()?);
    let parent = file.parent()?.canonicalize().ok()?;
    if !parent.starts_with(checkout) {
        return None;
    }
    let file = parent.join(file.file_name()?);
    let metadata = file.symlink_metadata().ok()?;
    Some((file, metadata))
}

fn working_version(checkout: &Path, path: &[u8], read: FileRead) -> Option<FileVersionDetails> {
    let (file, metadata) = working_file(checkout, path)?;
    if metadata.is_symlink() {
        let size = fs::read_link(file)
            .ok()
            .map(|target| target.as_os_str().len() as u64);
        return Some(version_details(path, SYMLINK_MODE, size, None, read));
    }
    if metadata.is_dir() {
        return Some(version_details(path, GITLINK_MODE, None, None, read));
    }
    let size = metadata.is_file().then(|| metadata.len());
    let bytes = size
        .filter(|&size| read != FileRead::Metadata && size <= read.limit())
        .and_then(|size| {
            let mut bytes = Vec::new();
            fs::File::open(file)
                .ok()?
                .take(size + 1)
                .read_to_end(&mut bytes)
                .ok()?;
            (bytes.len() as u64 == size).then_some(bytes)
        });
    Some(version_details(path, "", size, bytes.as_deref(), read))
}

fn version_details(
    path: &[u8],
    mode: &str,
    byte_size: Option<u64>,
    bytes: Option<&[u8]>,
    read: FileRead,
) -> FileVersionDetails {
    if read == FileRead::DiffText {
        return FileVersionDetails {
            path: git::display_path(path),
            byte_size,
            format: None,
            preview: None,
            text: bytes
                .filter(|bytes| !bytes.contains(&0))
                .and_then(|bytes| std::str::from_utf8(bytes).ok())
                .map(str::to_owned),
        };
    }
    let path = git::display_path(path);
    let mut preview = None;
    let data = bytes.unwrap_or_default();
    let format = match (mode, data) {
        (SYMLINK_MODE, _) => Some("Symbolic link"),
        (GITLINK_MODE, _) => Some("Submodule"),
        _ => {
            if let Some((format, mime)) = image_format(data) {
                preview = Some(format!("data:{mime};base64,{}", STANDARD.encode(data)));
                Some(format)
            } else if data.starts_with(b"%PDF-") {
                Some("PDF")
            } else if data.starts_with(b"PK\x03\x04") {
                Some("ZIP")
            } else {
                match Path::new(&path)
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .map(str::to_ascii_lowercase)
                    .as_deref()
                {
                    Some("jpg" | "jpeg") => Some("JPEG"),
                    Some("png") => Some("PNG"),
                    Some("gif") => Some("GIF"),
                    Some("webp") => Some("WebP"),
                    _ if bytes.is_some()
                        && !data.contains(&0)
                        && std::str::from_utf8(data).is_ok() =>
                    {
                        Some("Text")
                    }
                    _ => None,
                }
            }
        }
    };
    FileVersionDetails {
        path,
        byte_size,
        format,
        preview,
        text: None,
    }
}

fn image_format(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    match bytes {
        [0xff, 0xd8, 0xff, ..] => Some(("JPEG", "image/jpeg")),
        [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, ..] => Some(("PNG", "image/png")),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some(("GIF", "image/gif")),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some(("WebP", "image/webp")),
        _ => None,
    }
}
