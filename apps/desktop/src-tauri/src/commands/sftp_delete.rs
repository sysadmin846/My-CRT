use tauri::State;

use crate::AppState;

#[tauri::command]
pub async fn sftp_delete(
  state: State<'_, AppState>,
  session_id: String,
  path: String,
  is_dir: bool,
) -> Result<(), String> {
  let session_mgr = state.session_mgr.clone();
  tauri::async_runtime::spawn_blocking(move || {
    session_mgr
      .sftp_delete(&session_id, path, is_dir)
      .map_err(|e| format!("删除失败: {e}"))
  })
  .await
  .map_err(|e| format!("删除失败: {e}"))?
}

