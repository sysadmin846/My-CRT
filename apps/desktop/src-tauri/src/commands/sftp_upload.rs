use tauri::State;

use crate::AppState;

#[tauri::command]
pub async fn sftp_upload(
  state: State<'_, AppState>,
  session_id: String,
  local_path: String,
  remote_path: String,
) -> Result<(), String> {
  let session_mgr = state.session_mgr.clone();
  tauri::async_runtime::spawn_blocking(move || {
    session_mgr
      .sftp_upload(&session_id, local_path, remote_path)
      .map_err(|e| format!("上传失败: {e}"))
  })
  .await
  .map_err(|e| format!("上传失败: {e}"))?
}
