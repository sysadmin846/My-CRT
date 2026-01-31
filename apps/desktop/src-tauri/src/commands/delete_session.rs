use tauri::State;

use crate::storage::keychain::KeychainStore;
use crate::AppState;

#[tauri::command]
pub fn delete_session(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
  log::info!("delete_session 请求: {}", session_id);

  // 先断开（如果已经连接）
  state.session_mgr.disconnect(&session_id).ok();

  state
    .db
    .delete_session(&session_id)
    .map_err(|e| format!("删除会话失败: {e}"))?;

  KeychainStore::delete_password(&session_id).ok();
  if let Ok(mut cache) = state.password_cache.lock() {
    cache.remove(&session_id);
  }
  log::info!("delete_session 完成: {}", session_id);
  Ok(())
}
