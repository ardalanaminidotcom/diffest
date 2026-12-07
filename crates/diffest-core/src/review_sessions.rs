use crate::{Application, DiffLayout, ReviewSelection};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::PathBuf};

pub(crate) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS project_review_sessions (
        project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        last_opened INTEGER,
        snapshot TEXT
    );";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewTab {
    Worktree,
    Commit,
    Range,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSession {
    pub checkout: PathBuf,
    pub tab: ReviewTab,
    pub commit: String,
    pub range: ReviewSelection,
    pub layout: Option<DiffLayout>,
    pub file: Option<String>,
    pub offset: f64,
    pub collapsed: Option<bool>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedReviewSessions {
    pub last_project_id: Option<i64>,
    pub sessions: BTreeMap<i64, ReviewSession>,
}

impl Application {
    pub fn read_review_sessions(&self) -> Result<SavedReviewSessions, String> {
        let connection = self.connect()?;
        let read = || {
            let mut query = connection.prepare(
                "SELECT project_id, last_opened IS NOT NULL, snapshot
                 FROM project_review_sessions ORDER BY last_opened DESC",
            )?;
            let mut rows = query.query([])?;
            let mut saved = SavedReviewSessions::default();
            while let Some(row) = rows.next()? {
                let project = row.get(0)?;
                if saved.last_project_id.is_none() && row.get::<_, bool>(1)? {
                    saved.last_project_id = Some(project);
                }
                let snapshot: Option<String> = row.get(2)?;
                if let Some(session) = snapshot.and_then(|data| serde_json::from_str(&data).ok()) {
                    saved.sessions.insert(project, session);
                }
            }
            Ok::<_, rusqlite::Error>(saved)
        };
        read().map_err(|error| format!("Cannot read saved reviews: {error}"))
    }

    pub fn remember_review_project(&self, project_id: i64) -> Result<(), String> {
        self.connect()?
            .execute(
                "INSERT INTO project_review_sessions (project_id, last_opened)
                 VALUES (?1, (SELECT COALESCE(MAX(last_opened), 0) + 1 FROM project_review_sessions))
                 ON CONFLICT (project_id) DO UPDATE SET last_opened = excluded.last_opened",
                [project_id],
            )
            .map(|_| ())
            .map_err(|error| format!("Cannot save the last review project: {error}"))
    }

    pub fn save_review_session(
        &self,
        project_id: i64,
        session: &ReviewSession,
    ) -> Result<(), String> {
        let snapshot = serde_json::to_string(session)
            .map_err(|error| format!("Cannot serialize review session: {error}"))?;
        self.connect()?
            .execute(
                "INSERT INTO project_review_sessions (project_id, snapshot)
                 VALUES (?1, ?2)
                 ON CONFLICT (project_id) DO UPDATE SET snapshot = excluded.snapshot",
                params![project_id, snapshot],
            )
            .map(|_| ())
            .map_err(|error| format!("Cannot save review session: {error}"))
    }
}
