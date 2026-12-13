use rusqlite::{params, Connection, Row};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

pub const DEFAULT_LIMIT: u32 = 200;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub request: serde_json::Value,
    pub status: Option<i64>,
    pub time_ms: Option<i64>,
    pub size_bytes: Option<i64>,
    pub error: Option<String>,
    pub created_at: i64,
    /** Response snapshot (frontend `StoredResponse`), JSON. */
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response: Option<serde_json::Value>,
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<(HistoryEntry, String, Option<String>)> {
    Ok((
        HistoryEntry {
            id: row.get(0)?,
            request: serde_json::Value::Null,
            status: row.get(2)?,
            time_ms: row.get(3)?,
            size_bytes: row.get(4)?,
            error: row.get(5)?,
            created_at: row.get(6)?,
            response: None,
        },
        row.get(1)?,
        row.get(7)?,
    ))
}

/// Newest first.
pub fn list(conn: &Connection, limit: u32) -> AppResult<Vec<HistoryEntry>> {
    let mut stmt = conn.prepare(
        "SELECT id, request, status, time_ms, size_bytes, error, created_at, response
         FROM history ORDER BY created_at DESC, rowid DESC LIMIT ?1",
    )?;
    let rows = stmt.query_map(params![limit], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter()
        .map(|(mut h, json, response)| {
            h.request = serde_json::from_str(&json)
                .map_err(|e| AppError::Storage(format!("Corrupt history entry ({}): {e}", h.id)))?;
            // A broken snapshot only loses the stored response, not the entry.
            h.response = response.and_then(|r| serde_json::from_str(&r).ok());
            Ok(h)
        })
        .collect()
}

/// Inserts the entry and keeps only the newest `max_entries`.
pub fn add(conn: &mut Connection, entry: &HistoryEntry, max_entries: u32) -> AppResult<()> {
    let json = serde_json::to_string(&entry.request).map_err(|e| AppError::Storage(e.to_string()))?;
    let response = entry
        .response
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT OR REPLACE INTO history (id, request, status, time_ms, size_bytes, error, created_at, response)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![entry.id, json, entry.status, entry.time_ms, entry.size_bytes, entry.error, entry.created_at, response],
    )?;
    tx.execute(
        "DELETE FROM history WHERE rowid NOT IN (
             SELECT rowid FROM history ORDER BY created_at DESC, rowid DESC LIMIT ?1)",
        params![max_entries],
    )?;
    tx.commit()?;
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM history WHERE id = ?1", params![id])?;
    Ok(())
}

pub fn clear(conn: &Connection) -> AppResult<()> {
    conn.execute("DELETE FROM history", [])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    fn entry(i: i64) -> HistoryEntry {
        HistoryEntry {
            id: format!("h{i}"),
            request: serde_json::json!({ "url": format!("https://x.test/{i}") }),
            status: Some(200),
            time_ms: Some(10),
            size_bytes: Some(5),
            error: None,
            created_at: i,
            response: if i == 1 { Some(serde_json::json!({ "status": 200, "body": "{}" })) } else { None },
        }
    }

    #[test]
    fn stores_response_snapshot() {
        let db = Database::open_in_memory().unwrap();
        let mut conn = db.conn();
        add(&mut conn, &entry(1), 10).unwrap();
        add(&mut conn, &entry(2), 10).unwrap();
        let all = list(&conn, 10).unwrap();
        assert_eq!(all[0].response, None);
        assert_eq!(all[1].response.as_ref().unwrap()["status"], 200);
    }

    #[test]
    fn keeps_only_newest_entries() {
        let db = Database::open_in_memory().unwrap();
        let mut conn = db.conn();
        for i in 0..205 {
            add(&mut conn, &entry(i), DEFAULT_LIMIT).unwrap();
        }
        let all = list(&conn, 1000).unwrap();
        assert_eq!(all.len(), 200);
        assert_eq!(all[0].id, "h204");
        assert_eq!(all[199].id, "h5");
        assert_eq!(all[0].request["url"], "https://x.test/204");
    }

    #[test]
    fn delete_and_clear() {
        let db = Database::open_in_memory().unwrap();
        let mut conn = db.conn();
        add(&mut conn, &entry(1), 10).unwrap();
        add(&mut conn, &entry(2), 10).unwrap();
        delete(&conn, "h1").unwrap();
        assert_eq!(list(&conn, 10).unwrap().len(), 1);
        clear(&conn).unwrap();
        assert!(list(&conn, 10).unwrap().is_empty());
    }
}
