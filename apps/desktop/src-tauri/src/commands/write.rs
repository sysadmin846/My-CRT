use tauri::State;

use crate::AppState;

#[tauri::command]
pub fn write(state: State<'_, AppState>, session_id: String, data: String) -> Result<(), String> {
  state
    .session_mgr
    .write(&session_id, data)
    .map_err(|e| format!("写入失败: {e}"))
}

