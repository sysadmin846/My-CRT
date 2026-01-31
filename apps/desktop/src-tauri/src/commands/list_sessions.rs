use tauri::State;

use crate::core::model::SessionInfo;
use crate::AppState;

#[tauri::command]
pub fn list_sessions(state: State<'_, AppState>) -> Result<Vec<SessionInfo>, String> {
  log::debug!("list_sessions 请求");
  state
    .db
    .list_sessions()
    .map_err(|e| format!("读取会话失败: {e}"))
}
