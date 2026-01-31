use tauri::State;

use crate::AppState;

#[tauri::command]
pub fn disconnect(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
  state
    .session_mgr
    .disconnect(&session_id)
    .map_err(|e| format!("断开失败: {e}"))
}

