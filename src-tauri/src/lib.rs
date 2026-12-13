mod commands;
mod db;
mod error;
mod grpc;
mod http;
mod secrets;

use tauri::Manager;

use db::Database;
use http::{CancellationMap, HttpEngine};

pub struct AppState {
    pub engine: HttpEngine,
    pub cancellations: CancellationMap,
    pub db: Database,
    pub secrets: secrets::Secrets,
}

#[cfg(target_os = "macos")]
fn build_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, PredefinedMenuItem, Submenu};
    // Same as Tauri's default macOS menu, minus "Close Window" (⌘W), so ⌘W/⌘T reach the webview
    // and close/open request tabs instead.
    let app_menu = Submenu::with_items(
        app,
        "Pigeon",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window_menu = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &edit_menu, &window_menu])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());
    #[cfg(feature = "updater")]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    let result = builder
        .setup(|app| {
            let path = app.path().app_data_dir()?.join("appdata.db");
            let db = Database::open(&path)?;
            app.manage(AppState { engine: HttpEngine::default(), cancellations: CancellationMap::default(), db, secrets: secrets::Secrets::new(Box::new(secrets::OsKeyring)) });
            app.manage(commands::oauth_commands::OAuthSessions::default());
            app.manage(commands::mock_commands::MockServerState::default());
            app.manage(commands::workspace_commands::WorkspaceState::default());
            app.manage(commands::grpc_commands::GrpcState::default());
            #[cfg(target_os = "macos")]
            app.set_menu(build_menu(app.handle())?)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::http_commands::send_http_request,
            commands::http_commands::cancel_http_request,
            commands::http_commands::stream_http_request,
            commands::db_commands::db_list_collections,
            commands::db_commands::db_save_collection,
            commands::db_commands::db_delete_collection,
            commands::db_commands::db_list_requests,
            commands::db_commands::db_save_request,
            commands::db_commands::db_delete_request,
            commands::db_commands::db_list_history,
            commands::db_commands::db_add_history,
            commands::db_commands::db_delete_history,
            commands::db_commands::db_clear_history,
            commands::db_commands::db_get_value,
            commands::db_commands::db_set_value,
            commands::db_commands::db_list_environments,
            commands::db_commands::db_save_environment,
            commands::db_commands::db_delete_environment,
            commands::db_commands::secret_storage_status,
            commands::io_commands::read_text_file,
            commands::io_commands::write_export_file,
            commands::mock_commands::mock_start,
            commands::mock_commands::mock_stop,
            commands::mock_commands::mock_status,
            commands::mock_commands::mock_respond,
            commands::workspace_commands::workspace_pick_folder,
            commands::workspace_commands::workspace_read,
            commands::workspace_commands::workspace_write,
            commands::workspace_commands::workspace_watch,
            commands::workspace_commands::workspace_unlink,
            commands::grpc_commands::grpc_describe,
            commands::grpc_commands::grpc_invoke,
            commands::grpc_commands::grpc_stream_open,
            commands::grpc_commands::grpc_stream_send,
            commands::grpc_commands::grpc_stream_end,
            commands::grpc_commands::grpc_codec_encode,
            commands::grpc_commands::grpc_codec_decode,
            commands::oauth_commands::oauth_listen,
            commands::oauth_commands::oauth_wait,
            commands::oauth_commands::oauth_cancel,
            commands::update_commands::check_for_update,
            commands::update_commands::install_update,
        ])
        .run(tauri::generate_context!());
    if let Err(e) = result {
        eprintln!("Failed to start the application: {e}");
        std::process::exit(1);
    }
}
