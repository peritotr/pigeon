use rusqlite::{params, Connection, Row};
use serde::{Deserialize, Serialize};

use crate::error::AppResult;

/// A top-level collection (`parent_id == None`) or a nested folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub sort_order: i64,
    pub created_at: i64,
    pub updated_at: i64,
    /// Collection/folder auth inherited by requests (frontend `AuthConfig`), JSON.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth: Option<serde_json::Value>,
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<Collection> {
    let auth: Option<String> = row.get(6)?;
    Ok(Collection {
        id: row.get(0)?,
        parent_id: row.get(1)?,
        name: row.get(2)?,
        sort_order: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
        auth: auth.and_then(|a| serde_json::from_str(&a).ok()),
    })
}

pub fn list(conn: &Connection) -> AppResult<Vec<Collection>> {
    let mut stmt = conn.prepare(
        "SELECT id, parent_id, name, sort_order, created_at, updated_at, auth FROM collections ORDER BY sort_order, created_at",
    )?;
    let rows = stmt.query_map([], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Insert or update.
pub fn save(conn: &Connection, c: &Collection) -> AppResult<()> {
    let auth = c.auth.as_ref().map(serde_json::to_string).transpose().map_err(|e| crate::error::AppError::Storage(e.to_string()))?;
    conn.execute(
        "INSERT INTO collections (id, parent_id, name, sort_order, created_at, updated_at, auth)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET parent_id = excluded.parent_id, name = excluded.name,
             sort_order = excluded.sort_order, updated_at = excluded.updated_at, auth = excluded.auth",
        params![c.id, c.parent_id, c.name, c.sort_order, c.created_at, c.updated_at, auth],
    )?;
    Ok(())
}

/// Deletes the collection; sub-folders and requests are removed by `ON DELETE CASCADE`.
pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM collections WHERE id = ?1", params![id])?;
    Ok(())
}

#[cfg(test)]
pub(crate) fn sample(id: &str, parent: Option<&str>) -> Collection {
    Collection {
        id: id.into(),
        parent_id: parent.map(Into::into),
        name: format!("name-{id}"),
        sort_order: 0,
        created_at: 1,
        updated_at: 1,
        auth: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{requests, Database};

    #[test]
    fn save_upserts_and_lists() {
        let db = Database::open_in_memory().unwrap();
        let conn = db.conn();
        let mut c = sample("a", None);
        save(&conn, &c).unwrap();
        c.name = "renamed".into();
        c.updated_at = 2;
        save(&conn, &c).unwrap();
        let all = list(&conn).unwrap();
        assert_eq!(all, vec![c]);
    }

    #[test]
    fn delete_cascades_to_folders_and_requests() {
        let db = Database::open_in_memory().unwrap();
        let conn = db.conn();
        save(&conn, &sample("root", None)).unwrap();
        save(&conn, &sample("child", Some("root"))).unwrap();
        save(&conn, &sample("grandchild", Some("child"))).unwrap();
        save(&conn, &sample("other", None)).unwrap();
        requests::save(&conn, &requests::sample("r1", "grandchild")).unwrap();
        requests::save(&conn, &requests::sample("r2", "other")).unwrap();

        delete(&conn, "root").unwrap();

        let ids: Vec<_> = list(&conn).unwrap().into_iter().map(|c| c.id).collect();
        assert_eq!(ids, vec!["other"]);
        let reqs: Vec<_> = requests::list(&conn).unwrap().into_iter().map(|r| r.id).collect();
        assert_eq!(reqs, vec!["r2"]);
    }

    #[test]
    fn stores_collection_auth() {
        let db = Database::open_in_memory().unwrap();
        let conn = db.conn();
        let mut c = sample("a", None);
        c.auth = Some(serde_json::json!({ "type": "bearer", "token": "{{token}}" }));
        save(&conn, &c).unwrap();
        assert_eq!(list(&conn).unwrap()[0].auth, c.auth);
    }

    #[test]
    fn rejects_unknown_parent() {
        let db = Database::open_in_memory().unwrap();
        assert!(save(&db.conn(), &sample("x", Some("missing"))).is_err());
    }
}
