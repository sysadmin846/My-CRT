use tauri::State;

use crate::core::model::ConnectionType;
use crate::storage::keychain::KeychainStore;
use crate::AppState;

#[tauri::command]
pub fn connect(
  state: State<'_, AppState>,
  session_id: String,
  cols: u16,
  rows: u16,
) -> Result<(), String> {
  log::info!("connect 请求: session_id={} cols={} rows={}", session_id, cols, rows);
  let session = state
    .db
    .get_session(&session_id)
    .map_err(|e| format!("读取会话失败: {e}"))?
    .ok_or_else(|| "会话不存在".to_string())?;

  if matches!(
    session.connection_type,
    Some(ConnectionType::DbMysql) | Some(ConnectionType::DbPostgres)
  ) {
    return Err("数据库会话不支持终端连接（请使用数据库面板）".to_string());
  }

  state
    .session_mgr
    .connect(session, cols, rows, || {
      if let Ok(cache) = state.password_cache.lock() {
        if let Some(password) = cache.get(&session_id) {
          return Some(password.clone());
        }
      }

      match KeychainStore::get_password(&session_id) {
        Ok(password) => {
          if let Ok(mut cache) = state.password_cache.lock() {
            cache.insert(session_id.clone(), password.clone());
          }
          Some(password)
        }
        Err(_) => None,
      }
    })
    .map_err(|e| {
      log::error!("connect 失败: session_id={} err={}", session_id, e);
      format!("连接失败: {e}")
    })
}
