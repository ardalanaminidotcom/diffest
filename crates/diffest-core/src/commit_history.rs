use crate::{Application, Commit, git};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use std::{
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
};

const PAGE_SIZE: usize = 100;
// Only the display prefix is needed for a row. Drain the rest of oversized fields.
const FIELD_LIMIT: usize = 4 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitHistoryPage {
    pub tip: Option<String>,
    pub total: usize,
    pub offset: usize,
    pub page_size: usize,
    pub selected_index: Option<usize>,
    pub commits: Vec<Commit>,
}

pub(crate) struct CommitHistory {
    connection: Connection,
    _directory: tempfile::TempDir,
    checkout: PathBuf,
    tip: String,
    total: usize,
}

impl Application {
    pub fn open_commit_history(
        &self,
        checkout: &Path,
        selected: Option<&str>,
    ) -> Result<CommitHistoryPage, String> {
        let checkout = git::checkout_root(checkout)?;
        let mut cache = self.commit_history.lock().map_err(|error| error.to_string())?;
        let Ok(tip) = git::resolve_commit(&checkout, "HEAD") else {
            *cache = None;
            return Ok(CommitHistoryPage {
                tip: None,
                total: 0,
                offset: 0,
                page_size: PAGE_SIZE,
                selected_index: None,
                commits: Vec::new(),
            });
        };
        if cache
            .as_ref()
            .is_none_or(|history| history.checkout != checkout || history.tip != tip)
        {
            *cache = None;
            *cache = Some(CommitHistory::build(checkout, tip)?);
        }
        let history = cache.as_ref().expect("The history index is open");
        let selected_index = selected
            .map(|id| history.find(id))
            .transpose()?
            .flatten();
        let offset = (selected_index.unwrap_or(0) / PAGE_SIZE) * PAGE_SIZE;
        history.page(offset, selected_index).map_err(index_error)
    }

    pub fn commit_history_page(
        &self,
        checkout: &Path,
        tip: &str,
        offset: usize,
    ) -> Result<CommitHistoryPage, String> {
        let checkout = checkout
            .canonicalize()
            .map_err(|error| format!("Cannot open checkout: {error}"))?;
        let cache = self.commit_history.lock().map_err(|error| error.to_string())?;
        let history = cache
            .as_ref()
            .filter(|history| history.checkout == checkout && history.tip == tip)
            .ok_or("Commit history changed. Refresh the review to continue.")?;
        history.page(offset, None).map_err(index_error)
    }
}

impl CommitHistory {
    fn build(checkout: PathBuf, tip: String) -> Result<Self, String> {
        let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
        let mut connection = Connection::open(directory.path().join("history.sqlite3"))
            .map_err(index_error)?;
        connection.execute_batch(
            "PRAGMA temp_store = FILE;
             PRAGMA journal_mode = OFF;
             CREATE TABLE unsorted (id TEXT, timestamp INTEGER, author TEXT, subject TEXT);",
        ).map_err(index_error)?;
        let transaction = connection.transaction().map_err(index_error)?;
        let total = {
            let mut insert = transaction.prepare("INSERT INTO unsorted VALUES (?1, ?2, ?3, ?4)")
                .map_err(index_error)?;
            let mut total = 0;
            git::stream_git(
                &checkout,
                &[
                    "log",
                    "--no-show-signature",
                    "--no-notes",
                    "--no-decorate",
                    "--color=never",
                    "-z",
                    "--format=%H%x00%ct%x00%an%x00%s",
                    &tip,
                    "--",
                ],
                None,
                |stdout| {
                    let mut reader = BufReader::new(stdout);
                    let mut id = Vec::new();
                    let mut timestamp = Vec::new();
                    let mut author = Vec::new();
                    let mut subject = Vec::new();
                    while read_field(&mut reader, &mut id)? {
                        for field in [&mut timestamp, &mut author, &mut subject] {
                            if !read_field(&mut reader, field)? {
                                return Err("Unexpected end of Git log".into());
                            }
                        }
                        insert.execute(params![
                            String::from_utf8_lossy(&id),
                            String::from_utf8_lossy(&timestamp).parse::<i64>().ok(),
                            String::from_utf8_lossy(&author),
                            String::from_utf8_lossy(&subject),
                        ]).map_err(index_error)?;
                        total += 1;
                    }
                    Ok(())
                },
            )?;
            total
        };
        // Sorted rowids give each commit a stable position without an OFFSET scan.
        transaction.execute_batch(
            "CREATE TABLE history AS
               SELECT * FROM unsorted ORDER BY timestamp DESC, rowid;
             DROP TABLE unsorted;
             CREATE UNIQUE INDEX history_id ON history (id);",
        ).map_err(index_error)?;
        transaction.commit().map_err(index_error)?;
        Ok(Self { connection, _directory: directory, checkout, tip, total })
    }

    fn find(&self, id: &str) -> Result<Option<usize>, String> {
        self.connection.query_row(
            "SELECT rowid - 1 FROM history WHERE id = ?1",
            [id],
            |row| row.get(0),
        ).optional().map_err(index_error)
    }

    fn page(&self, offset: usize, selected_index: Option<usize>) -> rusqlite::Result<CommitHistoryPage> {
        let offset = offset.min(self.total);
        let mut query = self.connection.prepare(
            "SELECT id, timestamp, author, subject FROM history
             WHERE rowid > ?1 ORDER BY rowid LIMIT ?2",
        )?;
        let commits = query.query_map(params![offset, PAGE_SIZE], |row| {
            Ok(Commit {
                id: row.get(0)?,
                timestamp: row.get(1)?,
                author: row.get(2)?,
                subject: row.get(3)?,
            })
        })?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(CommitHistoryPage {
            tip: Some(self.tip.clone()),
            total: self.total,
            offset,
            page_size: PAGE_SIZE,
            selected_index,
            commits,
        })
    }
}

fn read_field(reader: &mut impl BufRead, field: &mut Vec<u8>) -> Result<bool, String> {
    field.clear();
    let mut truncated = false;
    loop {
        let buffer = reader
            .fill_buf()
            .map_err(|error| format!("Cannot read Git log: {error}"))?;
        if buffer.is_empty() {
            return if field.is_empty() { Ok(false) } else { Err("Unexpected end of Git log".into()) };
        }
        let delimiter = buffer.iter().position(|byte| *byte == 0);
        let length = delimiter.unwrap_or(buffer.len());
        let retained = length.min(FIELD_LIMIT - field.len());
        field.extend_from_slice(&buffer[..retained]);
        truncated |= retained < length;
        reader.consume(length + usize::from(delimiter.is_some()));

        if delimiter.is_some() {
            if truncated {
                field.extend_from_slice("…".as_bytes());
            }
            return Ok(true);
        }
    }
}

fn index_error(error: rusqlite::Error) -> String {
    format!("Cannot index commit history: {error}")
}
