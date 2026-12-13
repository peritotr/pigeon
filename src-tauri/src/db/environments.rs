use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::secrets::{account, Secrets};

/// An environment; `variables` is the frontend's `EnvVariable[]`, stored opaquely as JSON.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    pub id: String,
    pub name: String,
    pub color: String,
    pub sort_order: i64,
    pub variables: serde_json::Value,
    pub created_at: i64,
    pub updated_at: i64,
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<(Environment, String)> {
    Ok((
        Environment {
            id: row.get(0)?,
            name: row.get(1)?,
            color: row.get(2)?,
            sort_order: row.get(3)?,
            variables: serde_json::Value::Null,
            created_at: row.get(5)?,
            updated_at: row.get(6)?,
        },
        row.get(4)?,
    ))
}

pub fn list(conn: &Connection) -> AppResult<Vec<Environment>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, color, sort_order, variables, created_at, updated_at
         FROM environments ORDER BY sort_order, created_at",
    )?;
    let rows = stmt.query_map([], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter()
        .map(|(mut e, json)| {
            e.variables = serde_json::from_str(&json)
                .map_err(|err| AppError::Storage(format!("Corrupt environment ({}): {err}", e.id)))?;
            Ok(e)
        })
        .collect()
}

pub fn save(conn: &Connection, e: &Environment) -> AppResult<()> {
    let json = serde_json::to_string(&e.variables).map_err(|err| AppError::Storage(err.to_string()))?;
    conn.execute(
        "INSERT INTO environments (id, name, color, sort_order, variables, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color,
             sort_order = excluded.sort_order, variables = excluded.variables, updated_at = excluded.updated_at",
        params![e.id, e.name, e.color, e.sort_order, json, e.created_at, e.updated_at],
    )?;
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM environments WHERE id = ?1", params![id])?;
    Ok(())
}

// ---------- secrets ----------

/// Marks a variable whose value is in the OS credential store (the database keeps "").
const IN_STORE: &str = "secretInStore";

fn var_account(env_id: &str, v: &serde_json::Map<String, serde_json::Value>) -> Option<String> {
    v.get("id").and_then(|id| id.as_str()).filter(|id| !id.is_empty()).map(|id| account(env_id, id))
}

fn is_secret(v: &serde_json::Map<String, serde_json::Value>) -> bool {
    v.get("isSecret").and_then(|s| s.as_bool()).unwrap_or(false)
}

/// Accounts the stored row keeps in the credential store.
fn stored_accounts(conn: &Connection, env_id: &str) -> AppResult<HashSet<String>> {
    let json: Option<String> = conn
        .query_row("SELECT variables FROM environments WHERE id = ?1", params![env_id], |r| r.get(0))
        .optional()?;
    let vars: serde_json::Value = json.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or(serde_json::Value::Null);
    Ok(vars
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_object())
        .filter(|v| v.get(IN_STORE).and_then(|f| f.as_bool()).unwrap_or(false))
        .filter_map(|v| var_account(env_id, v))
        .collect())
}

/// Environments with secret values filled in from the credential store. Secrets still in the
/// database (older versions, or a store that was unavailable) are moved into the store.
pub fn list_with_secrets(conn: &Connection, secrets: &Secrets) -> AppResult<Vec<Environment>> {
    let mut envs = list(conn)?;
    for e in &mut envs {
        let mut needs_move = false;
        for v in e.variables.as_array_mut().into_iter().flatten().filter_map(|v| v.as_object_mut()) {
            let in_store = v.remove(IN_STORE).and_then(|f| f.as_bool()).unwrap_or(false);
            if in_store {
                if let Some(acct) = var_account(&e.id, v) {
                    v.insert("value".into(), serde_json::Value::String(secrets.read(&acct)));
                }
            } else if is_secret(v) && v.get("value").and_then(|x| x.as_str()).is_some_and(|x| !x.is_empty()) {
                needs_move = true;
            }
        }
        if needs_move && secrets.available() {
            save_with_secrets(conn, secrets, e)?;
        }
    }
    Ok(envs)
}

/// Saves an environment; non-empty secret values go to the credential store (when available).
pub fn save_with_secrets(conn: &Connection, secrets: &Secrets, e: &Environment) -> AppResult<()> {
    let previous = stored_accounts(conn, &e.id)?;
    let mut kept = HashSet::new();
    let mut stored = e.clone();
    if secrets.available() {
        for v in stored.variables.as_array_mut().into_iter().flatten().filter_map(|v| v.as_object_mut()) {
            if !is_secret(v) {
                continue;
            }
            let Some(acct) = var_account(&e.id, v) else { continue };
            let value = v.get("value").and_then(|x| x.as_str()).unwrap_or("").to_string();
            if value.is_empty() {
                // A value we failed to read shows as empty; keep it rather than delete it.
                if previous.contains(&acct) && secrets.was_unreadable(&acct) {
                    v.insert(IN_STORE.into(), serde_json::Value::Bool(true));
                    kept.insert(acct);
                }
            } else if secrets.store.set(&acct, &value).is_ok() {
                v.insert("value".into(), serde_json::Value::String(String::new()));
                v.insert(IN_STORE.into(), serde_json::Value::Bool(true));
                kept.insert(acct);
            }
            // If the store rejects the write, the value stays in the database.
        }
    }
    save(conn, &stored)?;
    if secrets.available() {
        for acct in previous.difference(&kept) {
            let _ = secrets.store.delete(acct);
        }
    }
    Ok(())
}

pub fn delete_with_secrets(conn: &Connection, secrets: &Secrets, id: &str) -> AppResult<()> {
    let previous = stored_accounts(conn, id)?;
    delete(conn, id)?;
    for acct in previous {
        let _ = secrets.store.delete(&acct);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    fn env(id: &str, order: i64) -> Environment {
        Environment {
            id: id.into(),
            name: format!("env-{id}"),
            color: "#22C55E".into(),
            sort_order: order,
            variables: serde_json::json!([{ "key": "base_url", "value": "https://x.test", "enabled": true, "isSecret": false }]),
            created_at: 1,
            updated_at: 1,
        }
    }

    #[test]
    fn crud_round_trip() {
        let db = Database::open_in_memory().unwrap();
        let conn = db.conn();
        save(&conn, &env("b", 2)).unwrap();
        let mut a = env("a", 1);
        save(&conn, &a).unwrap();
        a.name = "Production".into();
        a.variables = serde_json::json!([]);
        save(&conn, &a).unwrap();
        let all = list(&conn).unwrap();
        assert_eq!(all.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), vec!["a", "b"]);
        assert_eq!(all[0], a);
        delete(&conn, "a").unwrap();
        assert_eq!(list(&conn).unwrap().len(), 1);
    }

    mod secrets {
        use super::*;
        use crate::secrets::memory::MemoryStore;
        use crate::secrets::Secrets;
        use std::sync::Arc;

        struct Shared(Arc<MemoryStore>);
        impl crate::secrets::SecretStore for Shared {
            fn get(&self, a: &str) -> AppResult<Option<String>> {
                self.0.get(a)
            }
            fn set(&self, a: &str, v: &str) -> AppResult<()> {
                self.0.set(a, v)
            }
            fn delete(&self, a: &str) -> AppResult<()> {
                self.0.delete(a)
            }
            fn label(&self) -> Option<&'static str> {
                self.0.label()
            }
        }

        fn setup() -> (Database, Arc<MemoryStore>, Secrets) {
            let mem = Arc::new(MemoryStore::default());
            (Database::open_in_memory().unwrap(), mem.clone(), Secrets::new(Box::new(Shared(mem))))
        }

        fn with_vars(vars: serde_json::Value) -> Environment {
            Environment { variables: vars, ..env("e1", 1) }
        }

        fn raw_vars(conn: &Connection) -> serde_json::Value {
            let json: String = conn.query_row("SELECT variables FROM environments WHERE id = 'e1'", [], |r| r.get(0)).unwrap();
            serde_json::from_str(&json).unwrap()
        }

        #[test]
        fn secrets_go_to_the_store_not_the_database() {
            let (db, mem, secrets) = setup();
            let conn = db.conn();
            let e = with_vars(serde_json::json!([
                { "id": "v1", "key": "token", "value": "s3cr3t", "enabled": true, "isSecret": true },
                { "id": "v2", "key": "base", "value": "https://x.test", "enabled": true, "isSecret": false }
            ]));
            save_with_secrets(&conn, &secrets, &e).unwrap();
            let raw = raw_vars(&conn);
            assert_eq!(raw[0]["value"], "");
            assert_eq!(raw[0][IN_STORE], true);
            assert_eq!(raw[1]["value"], "https://x.test");
            assert_eq!(mem.snapshot().get("env/e1/v1").map(String::as_str), Some("s3cr3t"));
            // Reading gives the frontend the real value and hides the marker.
            assert_eq!(list_with_secrets(&conn, &secrets).unwrap()[0], e);
        }

        #[test]
        fn unmarking_or_removing_a_secret_deletes_it_from_the_store() {
            let (db, mem, secrets) = setup();
            let conn = db.conn();
            save_with_secrets(&conn, &secrets, &with_vars(serde_json::json!([
                { "id": "v1", "key": "a", "value": "1", "enabled": true, "isSecret": true },
                { "id": "v2", "key": "b", "value": "2", "enabled": true, "isSecret": true }
            ]))).unwrap();
            assert_eq!(mem.snapshot().len(), 2);
            save_with_secrets(&conn, &secrets, &with_vars(serde_json::json!([
                { "id": "v1", "key": "a", "value": "1", "enabled": true, "isSecret": false }
            ]))).unwrap();
            assert!(mem.snapshot().is_empty());
            assert_eq!(raw_vars(&conn)[0]["value"], "1");
            save_with_secrets(&conn, &secrets, &with_vars(serde_json::json!([{ "id": "v3", "key": "c", "value": "3", "enabled": true, "isSecret": true }]))).unwrap();
            delete_with_secrets(&conn, &secrets, "e1").unwrap();
            assert!(mem.snapshot().is_empty());
        }

        #[test]
        fn older_plain_secrets_move_into_the_store_on_load() {
            let (db, mem, secrets) = setup();
            let conn = db.conn();
            let e = with_vars(serde_json::json!([{ "id": "v1", "key": "token", "value": "legacy", "enabled": true, "isSecret": true }]));
            save(&conn, &e).unwrap();
            assert_eq!(list_with_secrets(&conn, &secrets).unwrap()[0], e);
            assert_eq!(raw_vars(&conn)[0]["value"], "");
            assert_eq!(mem.snapshot().get("env/e1/v1").map(String::as_str), Some("legacy"));
        }

        #[test]
        fn without_a_store_values_stay_in_the_database_and_unreadable_ones_are_kept() {
            let (db, mem, secrets) = setup();
            let conn = db.conn();
            mem.set_failing(true);
            let e = with_vars(serde_json::json!([{ "id": "v1", "key": "token", "value": "kept", "enabled": true, "isSecret": true }]));
            save_with_secrets(&conn, &secrets, &e).unwrap();
            assert_eq!(raw_vars(&conn)[0]["value"], "kept");
            assert_eq!(list_with_secrets(&conn, &secrets).unwrap()[0], e);

            // Stored while available, then reads fail: the empty value shown must not delete it.
            mem.set_failing(false);
            save_with_secrets(&conn, &secrets, &e).unwrap();
            mem.entries.lock().unwrap().insert("env/e1/v1".into(), "kept".into());
            let get_fails = Arc::new(MemoryStore::default());
            get_fails.set_failing(true);
            let failing = Secrets::new(Box::new(Shared(get_fails.clone())));
            let shown = list_with_secrets(&conn, &failing).unwrap();
            assert_eq!(shown[0].variables[0]["value"], "");
            get_fails.set_failing(false); // writes work again, the read failure is remembered
            save_with_secrets(&conn, &failing, &shown[0]).unwrap();
            assert_eq!(raw_vars(&conn)[0][IN_STORE], true);
        }
    }
}

