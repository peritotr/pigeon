//! Storage commands. They're `async` so Tauri runs them off the main thread.
use tauri::State;

use crate::db::collections::{self, Collection};
use crate::db::environments::{self, Environment};
use crate::db::history::{self, HistoryEntry};
use crate::db::requests::{self, SavedRequest};
use crate::db::kv;
use crate::error::AppResult;
use crate::AppState;

#[tauri::command]
pub async fn db_list_collections(state: State<'_, AppState>) -> AppResult<Vec<Collection>> {
    collections::list(&state.db.conn())
}

#[tauri::command]
pub async fn db_save_collection(state: State<'_, AppState>, collection: Collection) -> AppResult<()> {
    collections::save(&state.db.conn(), &collection)
}

#[tauri::command]
pub async fn db_delete_collection(state: State<'_, AppState>, id: String) -> AppResult<()> {
    collections::delete(&state.db.conn(), &id)
}

#[tauri::command]
pub async fn db_list_requests(state: State<'_, AppState>) -> AppResult<Vec<SavedRequest>> {
    requests::list(&state.db.conn())
}

#[tauri::command]
pub async fn db_save_request(state: State<'_, AppState>, request: SavedRequest) -> AppResult<()> {
    requests::save(&state.db.conn(), &request)
}

#[tauri::command]
pub async fn db_delete_request(state: State<'_, AppState>, id: String) -> AppResult<()> {
    requests::delete(&state.db.conn(), &id)
}

#[tauri::command]
pub async fn db_list_history(state: State<'_, AppState>, limit: Option<u32>) -> AppResult<Vec<HistoryEntry>> {
    history::list(&state.db.conn(), limit.unwrap_or(history::DEFAULT_LIMIT))
}

#[tauri::command]
pub async fn db_add_history(state: State<'_, AppState>, entry: HistoryEntry, max_entries: Option<u32>) -> AppResult<()> {
    history::add(&mut state.db.conn(), &entry, max_entries.unwrap_or(history::DEFAULT_LIMIT))
}

#[tauri::command]
pub async fn db_delete_history(state: State<'_, AppState>, id: String) -> AppResult<()> {
    history::delete(&state.db.conn(), &id)
}

#[tauri::command]
pub async fn db_clear_history(state: State<'_, AppState>) -> AppResult<()> {
    history::clear(&state.db.conn())
}

#[tauri::command]
pub async fn db_get_value(state: State<'_, AppState>, key: String) -> AppResult<Option<String>> {
    kv::get(&state.db.conn(), &key)
}

#[tauri::command]
pub async fn db_set_value(state: State<'_, AppState>, key: String, value: String) -> AppResult<()> {
    kv::set(&state.db.conn(), &key, &value)
}

#[tauri::command]
pub async fn db_list_environments(state: State<'_, AppState>) -> AppResult<Vec<Environment>> {
    environments::list_with_secrets(&state.db.conn(), &state.secrets)
}

#[tauri::command]
pub async fn db_save_environment(state: State<'_, AppState>, environment: Environment) -> AppResult<()> {
    environments::save_with_secrets(&state.db.conn(), &state.secrets, &environment)
}

#[tauri::command]
pub async fn db_delete_environment(state: State<'_, AppState>, id: String) -> AppResult<()> {
    environments::delete_with_secrets(&state.db.conn(), &state.secrets, &id)
}

/// Where secret values are kept: the credential store's name, or None (app database).
#[tauri::command]
pub async fn secret_storage_status(state: State<'_, AppState>) -> AppResult<Option<String>> {
    Ok(state.secrets.store.label().map(str::to_string))
}
