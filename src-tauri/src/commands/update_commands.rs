//! Auto-update. Compiled in with `--features updater` (release builds with a signing key);
//! otherwise the commands report that updates are not configured.
use serde::Serialize;
use tauri::AppHandle;

use crate::error::AppResult;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub configured: bool,
    pub current_version: String,
    pub available: bool,
    pub version: Option<String>,
    pub notes: Option<String>,
}

#[cfg(feature = "updater")]
#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> AppResult<UpdateInfo> {
    use crate::error::AppError;
    use tauri_plugin_updater::UpdaterExt;

    let current_version = app.package_info().version.to_string();
    let updater = app.updater().map_err(|e| AppError::Internal(format!("Updater is not available: {e}")))?;
    let update = updater
        .check()
        .await
        .map_err(|e| AppError::network(crate::error::NetworkCode::Other, format!("Update check failed: {e}")))?;
    Ok(UpdateInfo {
        configured: true,
        current_version,
        available: update.is_some(),
        version: update.as_ref().map(|u| u.version.clone()),
        notes: update.and_then(|u| u.body),
    })
}

#[cfg(feature = "updater")]
#[tauri::command]
pub async fn install_update(app: AppHandle) -> AppResult<()> {
    use crate::error::AppError;
    use tauri_plugin_updater::UpdaterExt;

    let updater = app.updater().map_err(|e| AppError::Internal(format!("Updater is not available: {e}")))?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|e| AppError::network(crate::error::NetworkCode::Other, format!("Update check failed: {e}")))?
    else {
        return Err(AppError::InvalidRequest("No update is available".into()));
    };
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| AppError::Internal(format!("Update failed: {e}")))?;
    app.restart();
}

#[cfg(not(feature = "updater"))]
#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> AppResult<UpdateInfo> {
    Ok(UpdateInfo {
        configured: false,
        current_version: app.package_info().version.to_string(),
        available: false,
        version: None,
        notes: None,
    })
}

#[cfg(not(feature = "updater"))]
#[tauri::command]
pub async fn install_update(_app: AppHandle) -> AppResult<()> {
    Err(crate::error::AppError::InvalidRequest("Updates are not configured for this build".into()))
}
