use tauri::State;

use crate::AppState;

#[tauri::command]
pub fn debug_log(_state: State<'_, AppState>, level: String, message: String) -> Result<(), String> {
  match level.as_str() {
    "debug" => log::debug!("{message}"),
    "info" => log::info!("{message}"),
    "warn" => log::warn!("{message}"),
    "error" => log::error!("{message}"),
    _ => log::info!("{message}"),
  }
  Ok(())
}

