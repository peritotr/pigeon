//! File I/O for import/export. Paths come from the native open/save dialogs.
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};

/// Collections larger than this are almost certainly not Postman JSON.
const MAX_READ_BYTES: u64 = 50 * 1024 * 1024;

pub fn read_text(path: &Path) -> AppResult<String> {
    let meta = std::fs::metadata(path).map_err(|e| AppError::Internal(format!("Cannot read {}: {e}", path.display())))?;
    if !meta.is_file() {
        return Err(AppError::InvalidRequest(format!("Not a file: {}", path.display())));
    }
    if meta.len() > MAX_READ_BYTES {
        return Err(AppError::InvalidRequest(format!("File is too large ({} bytes)", meta.len())));
    }
    std::fs::read_to_string(path).map_err(|e| AppError::Internal(format!("Cannot read {}: {e}", path.display())))
}

/// Extensions the save dialogs may produce: JSON exports and runner reports.
const WRITABLE_EXTENSIONS: &[&str] = &["json", "xml", "html"];

/// Only export/report files may be written (the save dialog enforces the extension).
pub fn write_export(path: &Path, content: &str) -> AppResult<()> {
    let allowed = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| WRITABLE_EXTENSIONS.iter().any(|w| e.eq_ignore_ascii_case(w)));
    if !allowed {
        return Err(AppError::InvalidRequest(format!(
            "Refusing to write {}: only .json, .xml and .html files can be saved",
            path.display()
        )));
    }
    std::fs::write(path, content).map_err(|e| AppError::Internal(format!("Cannot write {}: {e}", path.display())))
}

#[tauri::command]
pub async fn read_text_file(path: PathBuf) -> AppResult<String> {
    read_text(&path)
}

#[tauri::command]
pub async fn write_export_file(path: PathBuf, content: String) -> AppResult<()> {
    write_export(&path, &content)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_exports_and_reports_only() {
        let dir = std::env::temp_dir().join(format!("pigeon-io-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("export.json");
        write_export(&file, "{\"a\":1}").unwrap();
        assert_eq!(read_text(&file).unwrap(), "{\"a\":1}");
        write_export(&dir.join("report.XML"), "<testsuites/>").unwrap();
        write_export(&dir.join("report.html"), "<html></html>").unwrap();
        assert!(matches!(write_export(&dir.join("evil.sh"), "x"), Err(AppError::InvalidRequest(_))));
        assert!(matches!(write_export(&dir.join("noext"), "x"), Err(AppError::InvalidRequest(_))));
        assert!(matches!(read_text(&dir), Err(AppError::InvalidRequest(_))));
        assert!(read_text(&dir.join("missing.json")).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
}
