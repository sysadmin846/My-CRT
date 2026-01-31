use tauri::State;

use crate::AppState;

#[tauri::command]
pub async fn sftp_realpath(
  state: State<'_, AppState>,
  session_id: String,
  path: String,
) -> Result<String, String> {
  let session_mgr = state.session_mgr.clone();
  tauri::async_runtime::spawn_blocking(move || {
    session_mgr
      .sftp_realpath(&session_id, path)
      .map_err(|e| format!("解析远端路径失败: {e}"))
  })
  .await
  .map_err(|e| format!("解析远端路径失败: {e}"))?
}
