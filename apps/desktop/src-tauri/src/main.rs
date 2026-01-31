#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod core;
mod storage;
mod utils;

use std::collections::HashMap;
use std::sync::Mutex;

use crate::core::session_mgr::SessionManager;
use crate::storage::db::AppDb;
use crate::utils::log::init_logger;
use tauri::Manager;

pub struct AppState {
  pub db: AppDb,
  pub session_mgr: SessionManager,
  pub password_cache: Mutex<HashMap<String, String>>,
}

fn main() {
  tauri::Builder::default()
    .setup(|app| {
      init_logger(&app.handle())?;

      let db = AppDb::open(&app.handle())?;
      let session_mgr = SessionManager::new(app.handle().clone());

      app.manage(AppState {
        db,
        session_mgr,
        password_cache: Mutex::new(HashMap::new()),
      });
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      commands::debug_log::debug_log,
      commands::list_sessions::list_sessions,
      commands::upsert_session::upsert_session,
      commands::delete_session::delete_session,
      commands::connect::connect,
      commands::write::write,
      commands::resize::resize,
      commands::disconnect::disconnect,
      commands::db::db_test_connection,
      commands::db::db_list_databases,
      commands::db::db_list_schemas,
      commands::db::db_list_tables,
      commands::db::db_list_columns,
      commands::db::db_preview_table,
      commands::db::db_query,
      commands::sftp_list_dir::sftp_list_dir,
      commands::sftp_realpath::sftp_realpath,
      commands::sftp_download::sftp_download,
      commands::sftp_upload::sftp_upload,
      commands::sftp_delete::sftp_delete,
      commands::securecrt::securecrt_scan,
      commands::securecrt::securecrt_import
    ])
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
