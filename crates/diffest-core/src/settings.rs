use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;

use crate::{
    Application,
    category_settings::{Categorization, DEFAULT_FETCH_SECONDS, FETCH_KEY},
    git,
    reviews::project_id,
};

pub(crate) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS git_fetch_intervals (
        scope INTEGER PRIMARY KEY,
        seconds INTEGER NOT NULL CHECK (seconds = 0 OR seconds BETWEEN 30 AND 4294967295)
    );
    CREATE TABLE IF NOT EXISTS settings_sqlite_migrations (
        scope INTEGER PRIMARY KEY
    );
";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFetchSettings {
    pub global_seconds: u32,
    pub project_seconds: BTreeMap<i64, u32>,
}

impl Application {
    pub fn read_settings(
        &self,
        checkout: Option<&Path>,
        paths: &[String],
    ) -> Result<Categorization, String> {
        let db = self.connect()?;
        let global_error = self.migrate_settings(&db, 0, None).err();
        let project_error = checkout.and_then(|checkout| {
            project_id(&db, checkout)
                .and_then(|id| self.migrate_settings(&db, id, Some(checkout)))
                .err()
        });
        let mut settings = self.settings.read(checkout, paths);
        if let Some(error) = global_error {
            settings.global.error = Some(error);
            settings.global.version = None;
        }
        if let (Some(project), Some(error)) = (&mut settings.project, project_error) {
            project.error = Some(error);
            project.version = None;
        }
        Ok(settings)
    }

    pub fn git_fetch_settings(&self) -> Result<GitFetchSettings, String> {
        let db = self.connect()?;
        self.migrate_settings(&db, 0, None)?;
        let global_seconds = self
            .settings
            .read_policy(None, FETCH_KEY)?
            .unwrap_or(DEFAULT_FETCH_SECONDS);
        let mut query = db
            .prepare(
                "SELECT id, main_checkout, common_directory FROM projects
             WHERE main_checkout <> '' AND id NOT IN (SELECT project_id FROM project_sidebar WHERE removed)",
            )
            .map_err(settings_error)?;
        let projects = query
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(settings_error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(settings_error)?;

        let mut project_seconds = BTreeMap::new();
        for (id, main, common) in projects {
            let Some(checkout) = main_settings_checkout(&main, &common) else {
                // The unreachable checkout may have automatic fetching disabled.
                project_seconds.insert(id, 0);
                continue;
            };
            let seconds = self
                .migrate_settings(&db, id, Some(&checkout))
                .and_then(|()| self.settings.read_policy(Some(&checkout), FETCH_KEY));
            match seconds {
                Ok(Some(seconds)) => {
                    project_seconds.insert(id, seconds);
                }
                Ok(None) => {}
                // A bad project setting must not turn on automatic fetching.
                Err(_) => {
                    project_seconds.insert(id, 0);
                }
            }
        }
        Ok(GitFetchSettings {
            global_seconds,
            project_seconds,
        })
    }

    pub fn save_git_fetch_interval(
        &self,
        project_id: Option<i64>,
        seconds: Option<u32>,
        version: Option<&str>,
    ) -> Result<GitFetchSettings, String> {
        if matches!(seconds, Some(1..30)) || (project_id.is_none() && seconds.is_none()) {
            return Err("Enter 0 or a whole number of at least 30 seconds.".into());
        }

        let db = self.connect()?;
        let checkout = project_id.map(|id| {
            let (main, common): (String, String) = db.query_row(
                "SELECT main_checkout, common_directory FROM projects
                 WHERE id = ?1 AND main_checkout <> '' AND id NOT IN (SELECT project_id FROM project_sidebar WHERE removed)",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            ).optional().map_err(settings_error)?.ok_or("Project is not registered.")?;
            main_settings_checkout(&main, &common).ok_or_else(|| "Project has no main checkout.".to_string())
        }).transpose()?;
        self.migrate_settings(&db, 0, None)?;
        if let Some(checkout) = &checkout {
            self.migrate_settings(&db, project_id.unwrap(), Some(checkout))?;
        }
        self.settings
            .save_value(checkout.as_deref(), version, FETCH_KEY, seconds)?;
        self.git_fetch_settings()
    }

    pub(crate) fn migrate_settings(
        &self,
        db: &Connection,
        scope: i64,
        checkout: Option<&Path>,
    ) -> Result<(), String> {
        let migrated = |db: &Connection| -> Result<bool, String> {
            db.query_row(
                "SELECT EXISTS(SELECT 1 FROM settings_sqlite_migrations WHERE scope = ?1)",
                [scope],
                |row| row.get(0),
            )
            .map_err(settings_error)
        };
        if migrated(db)? {
            return Ok(());
        }
        let migrate = |db: &Connection| -> Result<(), String> {
            if migrated(db)? {
                return Ok(());
            }
            let read = |sql: &str| {
                db.query_row(sql, [scope], |row| row.get::<_, u32>(0))
                    .optional()
                    .map_err(settings_error)
            };
            let days = read("SELECT days FROM review_retention WHERE scope = ?1")?;
            let seconds = read("SELECT seconds FROM git_fetch_intervals WHERE scope = ?1")?;
            self.settings.migrate_sqlite(checkout, days, seconds)?;
            db.execute("INSERT INTO settings_sqlite_migrations VALUES (?1)", [scope])
                .map_err(settings_error)?;
            Ok(())
        };
        if db.is_autocommit() {
            let transaction = Transaction::new_unchecked(db, TransactionBehavior::Immediate)
                .map_err(settings_error)?;
            migrate(&transaction)?;
            transaction.commit().map_err(settings_error)
        } else {
            migrate(db)
        }
    }
}

pub(crate) fn main_settings_checkout(main: &str, common: &str) -> Option<PathBuf> {
    git::worktrees(Path::new(common), Path::new(main)).ok()?.0
}

fn settings_error(error: rusqlite::Error) -> String {
    format!("Cannot manage Diffest settings: {error}")
}
