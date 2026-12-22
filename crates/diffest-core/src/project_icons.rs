use crate::{Application, file_details::image_format, git};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
};

const MAX_BYTES: u64 = 512 * 1024;
const MAX_FILES: usize = 8;

pub(crate) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS project_icons (
        project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        choice TEXT NOT NULL
    );";

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ProjectIcon {
    File { path: String },
    Image { name: String, src: String },
    Lucide { name: String, color: String },
    Letters { text: String, color: String },
    Emoji { emoji: String },
}

#[derive(Serialize)]
pub struct ProjectIcons {
    pub choice: Option<ProjectIcon>,
    pub files: Vec<IconFile>,
    pub selected: Option<IconFile>,
}

#[derive(Serialize)]
pub struct IconFile {
    pub path: String,
    pub src: String,
    pub external: bool,
}

impl IconFile {
    pub fn from_selection(root: Option<&Path>, path: &Path) -> Result<Self, String> {
        let path = path.canonicalize().map_err(|error| error.to_string())?;
        let src = image(&path).ok_or("Choose a supported image up to 512 KB.")?;
        let relative = root.and_then(|dir| path.strip_prefix(dir).ok());
        let name = relative.unwrap_or_else(|| Path::new(path.file_name().unwrap_or_default()));
        Ok(Self {
            path: name
                .to_str()
                .ok_or("Choose a file with a UTF-8 path.")?
                .replace(std::path::MAIN_SEPARATOR, "/"),
            src,
            external: relative.is_none(),
        })
    }
}

fn project_file(root: &Path, path: &str) -> Option<IconFile> {
    if !Path::new(path)
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
    {
        return None;
    }
    let candidate = root.join(path).canonicalize().ok()?;
    if !candidate.starts_with(root) {
        return None;
    }
    Some(IconFile {
        path: path.into(),
        src: image(&candidate)?,
        external: false,
    })
}

fn image(path: &Path) -> Option<String> {
    let meta = path.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .ok()?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_BYTES {
        return None;
    }
    let mime = match image_format(&bytes) {
        Some((_, mime)) => mime,
        None if bytes.starts_with(&[0, 0, 1, 0]) => "image/x-icon",
        None if path.extension()?.eq_ignore_ascii_case("svg")
            && std::str::from_utf8(&bytes).ok()?.contains("<svg") =>
        {
            "image/svg+xml"
        }
        _ => return None,
    };
    Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

fn detect(root: &Path) -> Vec<IconFile> {
    let mut files = Vec::new();
    // Bound discovery to conventional locations, including desktop and web monorepos.
    for prefix in ["", "apps/desktop/", "apps/web/", "web/", "apps/website/"] {
        for folder in [
            "",
            "public/",
            "static/",
            "app/",
            "src/app/",
            "assets/",
            "src/",
            "src-tauri/icons/",
        ] {
            let directory = format!("{prefix}{folder}");
            let dir = root.join(&directory);
            if !dir.is_dir() || !dir.canonicalize().is_ok_and(|path| path.starts_with(root)) {
                continue;
            }
            for stem in ["favicon", "icon", "logo", "apple-touch-icon"] {
                for extension in ["svg", "png", "ico", "webp", "jpg", "jpeg"] {
                    if let Some(file) =
                        project_file(root, &format!("{directory}{stem}.{extension}"))
                    {
                        files.push(file);
                        if files.len() == MAX_FILES {
                            return files;
                        }
                    }
                }
            }
        }
    }
    files
}

impl Application {
    fn icon_settings(&self, id: i64) -> Result<(Option<PathBuf>, Option<ProjectIcon>), String> {
        let (common, checkout, saved) = self
            .connect()?
            .query_row(
                "SELECT common_directory, main_checkout, choice FROM projects
                 LEFT JOIN project_sidebar ON project_sidebar.project_id = projects.id
                 LEFT JOIN project_icons ON project_icons.project_id = projects.id
                 WHERE projects.id = ?1 AND NOT COALESCE(removed, 0)",
                [id],
                |row| {
                    Ok((
                        PathBuf::from(row.get::<_, String>(0)?),
                        PathBuf::from(row.get::<_, String>(1)?),
                        row.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .map_err(|error| format!("Cannot read project icon: {error}"))?;
        // A saved path may now belong to another folder. Use the same main checkout as the sidebar.
        let root = if common.is_absolute() {
            git::worktrees(&common, &checkout)
                .ok()
                .and_then(|(main, _)| main)
        } else {
            None
        };
        let choice = saved.and_then(|json| serde_json::from_str(&json).ok());
        Ok((root, choice))
    }

    pub fn project_icon_root(&self, id: i64) -> Result<Option<PathBuf>, String> {
        self.icon_settings(id).map(|(root, _)| root)
    }

    pub fn project_icons(&self, id: i64) -> Result<ProjectIcons, String> {
        let (root, choice) = self.icon_settings(id)?;
        let files = root.as_deref().map(detect).unwrap_or_default();
        let selected = match (&choice, &root) {
            (Some(ProjectIcon::File { path }), Some(root))
                if !files.iter().any(|f| f.path == *path) =>
            {
                project_file(root, path)
            }
            _ => None,
        };
        Ok(ProjectIcons {
            choice,
            files,
            selected,
        })
    }

    pub fn save_project_icon(&self, id: i64, choice: Option<ProjectIcon>) -> Result<(), String> {
        if let Some(ProjectIcon::File { path }) = &choice {
            let root = self.project_icon_root(id)?;
            if root
                .as_deref()
                .and_then(|root| project_file(root, path))
                .is_none()
            {
                return Err("Choose an available image in this project.".into());
            }
        }
        let db = self.connect()?;
        let result = if let Some(icon) = &choice {
            let json = serde_json::to_string(icon).map_err(|error| error.to_string())?;
            if json.len() > MAX_BYTES as usize * 2 {
                return Err("The icon is too large.".into());
            }
            db.execute(
                "INSERT INTO project_icons (project_id, choice)
                 SELECT id, ?2 FROM projects LEFT JOIN project_sidebar ON project_id = id
                 WHERE id = ?1 AND NOT COALESCE(removed, 0)
                 ON CONFLICT (project_id) DO UPDATE SET choice = excluded.choice",
                params![id, json],
            )
        } else {
            db.execute("DELETE FROM project_icons WHERE project_id = ?1", [id])
        };
        if matches!(result, Ok(0)) && choice.is_some() {
            return Err("This project is no longer in Diffest.".into());
        }
        result
            .map(|_| ())
            .map_err(|error| format!("Cannot save project icon: {error}"))
    }
}
