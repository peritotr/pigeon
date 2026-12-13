//! Workspace folders ("Save to Folder" / "Open Folder"): a collection kept as JSON files in a
//! directory the user picked, so a team can share it with Git.
//!
//! Safety: the webview never chooses a path by itself. A folder becomes usable only after the user
//! picks it in the native dialog opened by `workspace_pick_folder`; that list is kept in a file the
//! frontend cannot write. Inside such a folder only the format's own `.json` files are read,
//! written or deleted, and relative paths may not leave the folder.
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;

use notify::{RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::error::{AppError, AppResult};

const MAX_FILES: usize = 5000;
const MAX_FILE_BYTES: u64 = 5 * 1024 * 1024;
const MAX_DEPTH: usize = 12;
const ALLOWLIST_FILE: &str = "linked_folders.json";
pub const CHANGED_EVENT: &str = "workspace://changed";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FolderFile {
    pub path: String,
    pub content: String,
}

/// Same rule as `isManagedPath` in src/lib/workspaceFolder.ts.
pub fn is_managed(rel: &str) -> bool {
    if rel == "collection.json" || rel.ends_with(".request.json") || rel == "_folder.json" || rel.ends_with("/_folder.json") {
        return true;
    }
    match rel.strip_prefix("environments/") {
        Some(name) => !name.contains('/') && name.ends_with(".env.json"),
        None => false,
    }
}

/// A relative, forward-slash path that stays inside the root and names a managed file.
pub fn safe_relative(rel: &str) -> AppResult<PathBuf> {
    if rel.is_empty() || rel.contains('\\') || rel.contains('\0') || !is_managed(rel) {
        return Err(AppError::InvalidRequest(format!("Refusing workspace path {rel:?}")));
    }
    let path = Path::new(rel);
    if path.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err(AppError::InvalidRequest(format!("Refusing workspace path {rel:?}")));
    }
    Ok(path.to_path_buf())
}

/// Every managed file under `root` (hidden folders and node_modules are skipped).
pub fn read_tree(root: &Path) -> AppResult<Vec<FolderFile>> {
    let mut out = Vec::new();
    let mut stack: Vec<(PathBuf, String, usize)> = vec![(root.to_path_buf(), String::new(), 0)];
    while let Some((dir, prefix, depth)) = stack.pop() {
        let entries = std::fs::read_dir(&dir).map_err(|e| AppError::Internal(format!("Cannot read {}: {e}", dir.display())))?;
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let rel = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                if depth < MAX_DEPTH && !name.starts_with('.') && name != "node_modules" {
                    stack.push((entry.path(), rel, depth + 1));
                }
            } else if kind.is_file() && is_managed(&rel) {
                let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
                if len > MAX_FILE_BYTES {
                    return Err(AppError::InvalidRequest(format!("{rel} is larger than {MAX_FILE_BYTES} bytes")));
                }
                let content = std::fs::read_to_string(entry.path()).map_err(|e| AppError::Internal(format!("Cannot read {rel}: {e}")))?;
                out.push(FolderFile { path: rel, content });
                if out.len() > MAX_FILES {
                    return Err(AppError::InvalidRequest(format!("More than {MAX_FILES} files in the workspace folder")));
                }
            }
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}

/// The parent directory of `target`, resolved, must still be inside `root` (no symlink escapes).
fn ensure_inside(root: &Path, target: &Path, rel: &str) -> AppResult<()> {
    let parent = target.parent().ok_or_else(|| AppError::InvalidRequest(format!("Refusing workspace path {rel:?}")))?;
    let real = std::fs::canonicalize(parent).map_err(|e| AppError::Internal(format!("Cannot resolve {rel}: {e}")))?;
    if !real.starts_with(root) {
        return Err(AppError::InvalidRequest(format!("Refusing workspace path {rel:?}: it leads outside the folder")));
    }
    if std::fs::symlink_metadata(target).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(AppError::InvalidRequest(format!("Refusing workspace path {rel:?}: it is a symbolic link")));
    }
    Ok(())
}

/// Writes (atomically, via a temp file) and deletes managed files; removes directories left empty.
/// `root` must be canonical.
pub fn apply_changes(root: &Path, write: &[FolderFile], remove: &[String]) -> AppResult<()> {
    let mut touched_dirs: HashSet<PathBuf> = HashSet::new();
    for f in write {
        let rel = safe_relative(&f.path)?;
        let target = root.join(&rel);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| AppError::Internal(format!("Cannot create {}: {e}", parent.display())))?;
        }
        ensure_inside(root, &target, &f.path)?;
        let tmp = target.with_extension("json.tmp");
        std::fs::write(&tmp, &f.content).map_err(|e| AppError::Internal(format!("Cannot write {}: {e}", f.path)))?;
        std::fs::rename(&tmp, &target).map_err(|e| AppError::Internal(format!("Cannot write {}: {e}", f.path)))?;
    }
    for r in remove {
        let rel = safe_relative(r)?;
        let target = root.join(&rel);
        if !target.parent().is_some_and(Path::exists) {
            continue;
        }
        ensure_inside(root, &target, r)?;
        match std::fs::remove_file(&target) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(AppError::Internal(format!("Cannot delete {r}: {e}"))),
        }
        let mut dir = target.parent().map(Path::to_path_buf);
        while let Some(d) = dir {
            if d == root || !d.starts_with(root) {
                break;
            }
            touched_dirs.insert(d.clone());
            dir = d.parent().map(Path::to_path_buf);
        }
    }
    // Deepest first; only directories that are now empty (remove_dir fails otherwise).
    let mut dirs: Vec<PathBuf> = touched_dirs.into_iter().collect();
    dirs.sort_by_key(|d| std::cmp::Reverse(d.components().count()));
    for d in dirs {
        let _ = std::fs::remove_dir(&d);
    }
    Ok(())
}

/// Folders the user picked, plus the active watchers.
#[derive(Default)]
pub struct WorkspaceState {
    allowed: Mutex<Option<HashSet<PathBuf>>>,
    watchers: Mutex<HashMap<PathBuf, notify::RecommendedWatcher>>,
}

fn allowlist_path(app: &AppHandle) -> AppResult<PathBuf> {
    Ok(app.path().app_data_dir().map_err(|e| AppError::Internal(e.to_string()))?.join(ALLOWLIST_FILE))
}

fn with_allowed<T>(app: &AppHandle, state: &WorkspaceState, f: impl FnOnce(&mut HashSet<PathBuf>) -> T) -> AppResult<T> {
    let mut guard = state.allowed.lock().map_err(|_| AppError::Internal("workspace state poisoned".into()))?;
    if guard.is_none() {
        let loaded: Vec<PathBuf> = std::fs::read_to_string(allowlist_path(app)?).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        *guard = Some(loaded.into_iter().collect());
    }
    let set = guard.as_mut().ok_or_else(|| AppError::Internal("workspace state missing".into()))?;
    Ok(f(set))
}

fn save_allowed(app: &AppHandle, set: &HashSet<PathBuf>) -> AppResult<()> {
    let path = allowlist_path(app)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| AppError::Internal(e.to_string()))?;
    }
    let mut list: Vec<&PathBuf> = set.iter().collect();
    list.sort();
    std::fs::write(&path, serde_json::to_string_pretty(&list).map_err(|e| AppError::Internal(e.to_string()))?).map_err(|e| AppError::Internal(e.to_string()))
}

/// The canonical root if the user picked it before; an error otherwise.
fn allowed_root(app: &AppHandle, state: &WorkspaceState, root: &str) -> AppResult<PathBuf> {
    let canonical = std::fs::canonicalize(root).map_err(|e| AppError::InvalidRequest(format!("Workspace folder {root} is not available: {e}")))?;
    if with_allowed(app, state, |set| set.contains(&canonical))? {
        Ok(canonical)
    } else {
        Err(AppError::InvalidRequest(format!("{root} was not chosen in the folder picker; link it again")))
    }
}

/// Opens the native folder picker; the chosen folder is remembered as allowed.
#[tauri::command]
pub async fn workspace_pick_folder(app: AppHandle, state: State<'_, WorkspaceState>) -> AppResult<Option<String>> {
    let dialog_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || dialog_app.dialog().file().set_title("Choose a workspace folder").blocking_pick_folder())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let Some(folder) = picked else { return Ok(None) };
    let path = folder.into_path().map_err(|e| AppError::Internal(e.to_string()))?;
    let canonical = std::fs::canonicalize(&path).map_err(|e| AppError::Internal(e.to_string()))?;
    let snapshot = with_allowed(&app, &state, |set| {
        set.insert(canonical.clone());
        set.clone()
    })?;
    save_allowed(&app, &snapshot)?;
    Ok(Some(canonical.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn workspace_read(app: AppHandle, state: State<'_, WorkspaceState>, root: String) -> AppResult<Vec<FolderFile>> {
    let root = allowed_root(&app, &state, &root)?;
    tauri::async_runtime::spawn_blocking(move || read_tree(&root)).await.map_err(|e| AppError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn workspace_write(app: AppHandle, state: State<'_, WorkspaceState>, root: String, write: Vec<FolderFile>, remove: Vec<String>) -> AppResult<()> {
    let root = allowed_root(&app, &state, &root)?;
    tauri::async_runtime::spawn_blocking(move || apply_changes(&root, &write, &remove)).await.map_err(|e| AppError::Internal(e.to_string()))?
}

/// Emits `workspace://changed` (payload: the root) when files change, at most every 300 ms.
#[tauri::command]
pub async fn workspace_watch(app: AppHandle, state: State<'_, WorkspaceState>, root: String) -> AppResult<()> {
    let root = allowed_root(&app, &state, &root)?;
    let mut watchers = state.watchers.lock().map_err(|_| AppError::Internal("workspace state poisoned".into()))?;
    if watchers.contains_key(&root) {
        return Ok(());
    }
    let (tx, rx) = mpsc::channel::<()>();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            let relevant = event.paths.iter().any(|p| p.extension().is_some_and(|e| e == "json") && !p.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.')));
            if relevant {
                let _ = tx.send(());
            }
        }
    })
    .map_err(|e| AppError::Internal(format!("Cannot watch the folder: {e}")))?;
    watcher.watch(&root, RecursiveMode::Recursive).map_err(|e| AppError::Internal(format!("Cannot watch the folder: {e}")))?;
    let payload = root.to_string_lossy().into_owned();
    std::thread::spawn(move || {
        // Ends when the watcher (and with it `tx`) is dropped.
        while rx.recv().is_ok() {
            std::thread::sleep(Duration::from_millis(300));
            while rx.try_recv().is_ok() {}
            let _ = app.emit(CHANGED_EVENT, payload.clone());
        }
    });
    watchers.insert(root, watcher);
    Ok(())
}

/// Stops watching and forgets the folder (it must be picked again to be linked).
#[tauri::command]
pub async fn workspace_unlink(app: AppHandle, state: State<'_, WorkspaceState>, root: String) -> AppResult<()> {
    let Ok(canonical) = std::fs::canonicalize(&root) else { return Ok(()) };
    if let Ok(mut w) = state.watchers.lock() {
        w.remove(&canonical);
    }
    let snapshot = with_allowed(&app, &state, |set| {
        set.remove(&canonical);
        set.clone()
    })?;
    save_allowed(&app, &snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pigeon-ws-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn managed_paths_only() {
        for ok in ["collection.json", "a/_folder.json", "a/b/x.request.json", "environments/staging.env.json"] {
            assert!(is_managed(ok), "{ok}");
            assert!(safe_relative(ok).is_ok(), "{ok}");
        }
        for bad in ["../x.request.json", "/etc/x.request.json", "a/../../x.request.json", "README.md", "a\\b.request.json", "environments/a/b.env.json", "x.json", ".git/config", "./collection.json"] {
            assert!(safe_relative(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn writes_reads_and_removes_inside_the_root() {
        let root = std::fs::canonicalize(temp_dir("rw")).unwrap();
        std::fs::write(root.join("README.md"), "keep me").unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join(".git/x.request.json"), "{}").unwrap();
        let files = vec![
            FolderFile { path: "collection.json".into(), content: "{\"name\":\"C\"}\n".into() },
            FolderFile { path: "orders/_folder.json".into(), content: "{}\n".into() },
            FolderFile { path: "orders/list.request.json".into(), content: "{\"id\":\"r\"}\n".into() },
        ];
        apply_changes(&root, &files, &[]).unwrap();
        assert_eq!(read_tree(&root).unwrap(), {
            let mut f = files.clone();
            f.sort_by(|a, b| a.path.cmp(&b.path));
            f
        });
        apply_changes(&root, &[], &["orders/list.request.json".into(), "orders/_folder.json".into()]).unwrap();
        assert!(!root.join("orders").exists(), "empty folder removed");
        assert!(root.join("README.md").exists());
        assert!(apply_changes(&root, &[FolderFile { path: "../evil.request.json".into(), content: String::new() }], &[]).is_err());
        assert!(apply_changes(&root, &[], &["README.md".into()]).is_err());
        assert!(!root.parent().unwrap().join("evil.request.json").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn does_not_follow_symlinks() {
        let root = temp_dir("link");
        let outside = temp_dir("outside");
        std::fs::write(outside.join("secret.request.json"), "{}").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("linked")).unwrap();
        assert!(read_tree(&root).unwrap().is_empty());
        let root = std::fs::canonicalize(&root).unwrap();
        let write = [FolderFile { path: "linked/x.request.json".into(), content: "{}".into() }];
        assert!(apply_changes(&root, &write, &[]).is_err());
        assert!(!outside.join("x.request.json").exists());
        assert!(apply_changes(&root, &[], &["linked/secret.request.json".into()]).is_err());
        assert!(outside.join("secret.request.json").exists());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }
}
