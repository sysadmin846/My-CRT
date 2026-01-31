use tauri::State;

use crate::core::model::{SessionInfo, UpsertSessionPayload};
use crate::storage::keychain::KeychainStore;
use crate::AppState;

#[tauri::command]
pub fn upsert_session(
  state: State<'_, AppState>,
  payload: UpsertSessionPayload,
) -> Result<Vec<SessionInfo>, String> {
  log::info!(
    "upsert_session 请求: name={} host={} port={} username={}",
    payload.name,
    payload.host,
    payload.port,
    payload.username
  );
  let session = state
    .db
    .upsert_session(payload.clone())
    .map_err(|e| format!("保存会话失败: {e}"))?;

  if let Some(password) = payload.password.as_deref() {
    if !password.is_empty() {
      KeychainStore::set_password(&session.id, password)
        .map_err(|e| format!("保存密码到系统钥匙串失败: {e}"))?;
      if let Ok(mut cache) = state.password_cache.lock() {
        cache.insert(session.id.clone(), password.to_string());
      }
    }
  }

  state
    .db
    .list_sessions()
    .map_err(|e| format!("读取会话失败: {e}"))
}
