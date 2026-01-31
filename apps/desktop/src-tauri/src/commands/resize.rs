use tauri::State;

use crate::AppState;

#[tauri::command]
pub fn resize(state: State<'_, AppState>, session_id: String, cols: u16, rows: u16) -> Result<(), String> {
  state
    .session_mgr
    .resize(&session_id, cols, rows)
    .map_err(|e| format!("调整大小失败: {e}"))
}

