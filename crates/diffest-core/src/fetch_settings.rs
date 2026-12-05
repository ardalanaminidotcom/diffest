use std::collections::BTreeMap;

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Serialize;

use crate::Application;

pub(crate) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS git_fetch_intervals (
        scope INTEGER PRIMARY KEY,
        seconds INTEGER NOT NULL CHECK (seconds = 0 OR seconds BETWEEN 30 AND 4294967295)
    );
";

const DEFAULT_SECONDS: u32 = 60;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFetchSettings {
    pub global_seconds: u32,
    pub project_seconds: BTreeMap<i64, u32>,
}

impl Application {
    pub fn git_fetch_settings(&self) -> Result<GitFetchSettings, String> {
        read_settings(&self.connect()?).map_err(settings_error)
    }

    pub fn save_git_fetch_interval(
        &self,
        project_id: Option<i64>,
        seconds: Option<u32>,
    ) -> Result<GitFetchSettings, String> {
        if matches!(seconds, Some(1..30)) || (project_id.is_none() && seconds.is_none()) {
            return Err("Enter 0 or a whole number of at least 30 seconds.".into());
        }

        let mut db = self.connect()?;
        let db = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(settings_error)?;
        if let Some(id) = project_id {
            let exists = db
                .query_row("SELECT 1 FROM projects WHERE id = ?1", [id], |row| {
                    row.get::<_, i64>(0)
                })
                .optional()
                .map_err(settings_error)?;
            if exists.is_none() {
                return Err("Project is not registered.".into());
            }
        }

        let scope = project_id.unwrap_or(0);
        if let Some(seconds) = seconds {
            db.execute(
                "INSERT INTO git_fetch_intervals (scope, seconds) VALUES (?1, ?2)
                 ON CONFLICT (scope) DO UPDATE SET seconds = excluded.seconds",
                params![scope, seconds],
            )
            .map_err(settings_error)?;
        } else {
            db.execute("DELETE FROM git_fetch_intervals WHERE scope = ?1", [scope])
                .map_err(settings_error)?;
        }
        let saved = read_settings(&db).map_err(settings_error)?;
        db.commit().map_err(settings_error)?;
        Ok(saved)
    }
}

fn read_settings(db: &Connection) -> rusqlite::Result<GitFetchSettings> {
    let mut query = db.prepare("SELECT scope, seconds FROM git_fetch_intervals")?;
    let mut intervals = query
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<BTreeMap<i64, u32>>>()?;
    Ok(GitFetchSettings {
        global_seconds: intervals.remove(&0).unwrap_or(DEFAULT_SECONDS),
        project_seconds: intervals,
    })
}

fn settings_error(error: rusqlite::Error) -> String {
    format!("Cannot manage Git fetch settings: {error}")
}
