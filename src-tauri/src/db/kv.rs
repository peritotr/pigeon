use rusqlite::{params, Connection, OptionalExtension};

use crate::error::AppResult;

pub fn get(conn: &Connection, key: &str) -> AppResult<Option<String>> {
    Ok(conn.query_row("SELECT value FROM kv WHERE key = ?1", params![key], |r| r.get(0)).optional()?)
}

pub fn set(conn: &Connection, key: &str, value: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO kv (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    #[test]
    fn get_set_overwrite() {
        let db = Database::open_in_memory().unwrap();
        let conn = db.conn();
        assert_eq!(get(&conn, "session").unwrap(), None);
        set(&conn, "session", "1").unwrap();
        set(&conn, "session", "2").unwrap();
        assert_eq!(get(&conn, "session").unwrap().as_deref(), Some("2"));
    }
}
