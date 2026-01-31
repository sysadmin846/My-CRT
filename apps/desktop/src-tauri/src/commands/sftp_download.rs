use tauri::State;

use crate::AppState;

#[tauri::command]
pub async fn sftp_download(
  state: State<'_, AppState>,
  session_id: String,
  remote_path: String,
  local_path: String,
) -> Result<(), String> {
  let session_mgr = state.session_mgr.clone();
  tauri::async_runtime::spawn_blocking(move || {
    session_mgr
      .sftp_download(&session_id, remote_path, local_path)
      .map_err(|e| format!("下载失败: {e}"))
  })
  .await
  .map_err(|e| format!("下载失败: {e}"))?
}
