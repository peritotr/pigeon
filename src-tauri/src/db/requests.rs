use rusqlite::{params, Connection, Row};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// A saved request. `request` is the frontend's request definition, stored opaquely as JSON
/// so both platforms share one schema owned by `src/types/workspace.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedRequest {
    pub id: String,
    pub collection_id: String,
    pub name: String,
    pub sort_order: i64,
    pub request: serde_json::Value,
    pub created_at: i64,
    pub updated_at: i64,
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<(SavedRequest, String)> {
    Ok((
        SavedRequest {
            id: row.get(0)?,
            collection_id: row.get(1)?,
            name: row.get(2)?,
            sort_order: row.get(3)?,
            request: serde_json::Value::Null,
            created_at: row.get(5)?,
            updated_at: row.get(6)?,
        },
        row.get(4)?,
    ))
}

pub fn list(conn: &Connection) -> AppResult<Vec<SavedRequest>> {
    let mut stmt = conn.prepare(
        "SELECT id, collection_id, name, sort_order, request, created_at, updated_at
         FROM saved_requests ORDER BY sort_order, created_at",
    )?;
    let rows = stmt.query_map([], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter()
        .map(|(mut r, json)| {
            r.request = serde_json::from_str(&json)
                .map_err(|e| AppError::Storage(format!("Corrupt saved request ({}): {e}", r.id)))?;
            Ok(r)
        })
        .collect()
}

pub fn save(conn: &Connection, r: &SavedRequest) -> AppResult<()> {
    let json = serde_json::to_string(&r.request).map_err(|e| AppError::Storage(e.to_string()))?;
    conn.execute(
        "INSERT INTO saved_requests (id, collection_id, name, sort_order, request, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET collection_id = excluded.collection_id, name = excluded.name,
             sort_order = excluded.sort_order, request = excluded.request, updated_at = excluded.updated_at",
        params![r.id, r.collection_id, r.name, r.sort_order, json, r.created_at, r.updated_at],
    )?;
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM saved_requests WHERE id = ?1", params![id])?;
    Ok(())
}

#[cfg(test)]
pub(crate) fn sample(id: &str, collection_id: &str) -> SavedRequest {
    SavedRequest {
        id: id.into(),
        collection_id: collection_id.into(),
        name: format!("req-{id}"),
        sort_order: 0,
        request: serde_json::json!({ "method": "GET", "url": "https://x.test" }),
        created_at: 1,
        updated_at: 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{collections, Database};

    #[test]
    fn round_trips_json_and_updates() {
        let db = Database::open_in_memory().unwrap();
        let conn = db.conn();
        collections::save(&conn, &collections::sample("c", None)).unwrap();
        let mut r = sample("r", "c");
        save(&conn, &r).unwrap();
        r.request = serde_json::json!({ "method": "POST", "headers": [{ "key": "a" }] });
        r.name = "renamed".into();
        save(&conn, &r).unwrap();
        assert_eq!(list(&conn).unwrap(), vec![r]);
        delete(&conn, "r").unwrap();
        assert!(list(&conn).unwrap().is_empty());
    }

    #[test]
    fn requires_existing_collection() {
        let db = Database::open_in_memory().unwrap();
        assert!(save(&db.conn(), &sample("r", "missing")).is_err());
    }
}
