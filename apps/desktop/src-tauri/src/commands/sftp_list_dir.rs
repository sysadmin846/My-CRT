use tauri::State;

use crate::core::transport::ssh::RemoteFileEntry;
use crate::AppState;

#[tauri::command]
pub async fn sftp_list_dir(
  state: State<'_, AppState>,
  session_id: String,
  path: String,
) -> Result<Vec<RemoteFileEntry>, String> {
  let session_mgr = state.session_mgr.clone();
  tauri::async_runtime::spawn_blocking(move || {
    session_mgr
      .sftp_list_dir(&session_id, path)
      .map_err(|e| format!("读取远端目录失败: {e}"))
  })
  .await
  .map_err(|e| format!("读取远端目录失败: {e}"))?
}
