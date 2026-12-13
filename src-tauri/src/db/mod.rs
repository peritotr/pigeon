//! SQLite persistence: connection setup, versioned migrations and CRUD modules.

pub mod collections;
pub mod environments;
pub mod history;
pub mod kv;
pub mod requests;

use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use rusqlite::Connection;

use crate::error::{AppError, AppResult};

/// Each entry is applied once, in order; `PRAGMA user_version` records the last applied index.
/// Never edit a released migration — append a new one.
const MIGRATIONS: &[&str] = &[
    // 1: collections (+ nested folders), saved requests, history, key/value store
    r#"
    CREATE TABLE collections (
        id          TEXT PRIMARY KEY NOT NULL,
        parent_id   TEXT REFERENCES collections(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        sort_order  INTEGER NOT NULL DEFAULT 0,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
    );
    CREATE INDEX idx_collections_parent ON collections(parent_id);

    CREATE TABLE saved_requests (
        id             TEXT PRIMARY KEY NOT NULL,
        collection_id  TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
        name           TEXT NOT NULL,
        sort_order     INTEGER NOT NULL DEFAULT 0,
        request        TEXT NOT NULL,
        created_at     INTEGER NOT NULL,
        updated_at     INTEGER NOT NULL
    );
    CREATE INDEX idx_saved_requests_collection ON saved_requests(collection_id);

    CREATE TABLE history (
        id          TEXT PRIMARY KEY NOT NULL,
        request     TEXT NOT NULL,
        status      INTEGER,
        time_ms     INTEGER,
        size_bytes  INTEGER,
        error       TEXT,
        created_at  INTEGER NOT NULL
    );
    CREATE INDEX idx_history_created ON history(created_at DESC);

    CREATE TABLE kv (
        key    TEXT PRIMARY KEY NOT NULL,
        value  TEXT NOT NULL
    );
    "#,
    // 2: environments (variables stored as JSON; id 'global' is the always-applied Global env)
    r#"
    CREATE TABLE environments (
        id          TEXT PRIMARY KEY NOT NULL,
        name        TEXT NOT NULL,
        color       TEXT NOT NULL DEFAULT '',
        sort_order  INTEGER NOT NULL DEFAULT 0,
        variables   TEXT NOT NULL DEFAULT '[]',
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
    );
    "#,
    // 3: stored responses in history (diff / reopen) and collection-level auth (inherit)
    r#"
    ALTER TABLE history ADD COLUMN response TEXT;
    ALTER TABLE collections ADD COLUMN auth TEXT;
    "#,
];

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)
                .map_err(|e| AppError::Storage(format!("Could not create data directory ({}): {e}", dir.display())))?;
        }
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> AppResult<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(mut conn: Connection) -> AppResult<Self> {
        conn.pragma_update(None, "foreign_keys", true)?;
        migrate(&mut conn)?;
        Ok(Self { conn: Mutex::new(conn) })
    }

    pub fn conn(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|p| p.into_inner())
    }
}

pub fn migrate(conn: &mut Connection) -> AppResult<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    let current = usize::try_from(current).unwrap_or(0);
    if current > MIGRATIONS.len() {
        return Err(AppError::Storage(format!(
            "Database schema version ({current}) is newer than this app supports ({}). Please update the app.",
            MIGRATIONS.len()
        )));
    }
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(current) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", (index + 1) as i64)?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
pub fn schema_version() -> usize {
    MIGRATIONS.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_are_applied_once() {
        let db = Database::open_in_memory().unwrap();
        let mut conn = db.conn();
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v as usize, schema_version());
        migrate(&mut conn).unwrap(); // idempotent
        let fk: i64 = conn.query_row("PRAGMA foreign_keys", [], |r| r.get(0)).unwrap();
        assert_eq!(fk, 1);
    }

    #[test]
    fn upgrades_v1_database_in_place() {
        let mut conn = Connection::open_in_memory().unwrap();
        let tx = conn.transaction().unwrap();
        tx.execute_batch(MIGRATIONS[0]).unwrap();
        tx.pragma_update(None, "user_version", 1).unwrap();
        tx.execute("INSERT INTO kv (key, value) VALUES ('k', 'v')", []).unwrap();
        tx.commit().unwrap();
        migrate(&mut conn).unwrap();
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v as usize, schema_version());
        assert_eq!(kv::get(&conn, "k").unwrap().as_deref(), Some("v"));
        assert!(environments::list(&conn).unwrap().is_empty());
        assert!(collections::list(&conn).unwrap().is_empty());
        assert!(history::list(&conn, 10).unwrap().is_empty());
    }

    #[test]
    fn rejects_newer_database() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "user_version", 999).unwrap();
        assert!(matches!(migrate(&mut conn), Err(AppError::Storage(_))));
    }

    #[test]
    fn opens_file_database_and_persists() {
        let dir = std::env::temp_dir().join(format!("pigeon-test-{}", std::process::id()));
        let path = dir.join("nested/appdata.db");
        {
            let db = Database::open(&path).unwrap();
            kv::set(&db.conn(), "k", "v").unwrap();
        }
        let db = Database::open(&path).unwrap();
        assert_eq!(kv::get(&db.conn(), "k").unwrap().as_deref(), Some("v"));
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }
}
