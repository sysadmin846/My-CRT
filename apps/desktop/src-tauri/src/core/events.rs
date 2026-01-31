use serde::Serialize;
use tauri::AppHandle;
use tauri::Manager;

pub const CORE_EVENT_NAME: &str = "core://event";
pub const SFTP_PROGRESS_EVENT_NAME: &str = "sftp://progress";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TerminalStatus {
  Connecting,
  Connected,
  Disconnected,
  Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SftpDirection {
  Upload,
  Download,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpProgressPayload {
  pub session_id: String,
  pub direction: SftpDirection,
  pub local_path: String,
  pub remote_path: String,
  pub transferred: u64,
  pub total: Option<u64>,
  pub done: bool,
  pub ok: bool,
  pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum CoreEventPayload {
  #[serde(rename_all = "camelCase")]
  #[serde(rename = "terminal:data")]
  TerminalData { session_id: String, data: String },

  #[serde(rename_all = "camelCase")]
  #[serde(rename = "terminal:status")]
  TerminalStatus {
    session_id: String,
    status: TerminalStatus,
    message: Option<String>,
  },
}

pub fn emit_data(app: &AppHandle, session_id: &str, data: String) {
  let _ = app.emit_all(
    CORE_EVENT_NAME,
    CoreEventPayload::TerminalData {
      session_id: session_id.to_string(),
      data,
    },
  );
}

pub fn emit_status(app: &AppHandle, session_id: &str, status: TerminalStatus, message: Option<String>) {
  let _ = app.emit_all(
    CORE_EVENT_NAME,
    CoreEventPayload::TerminalStatus {
      session_id: session_id.to_string(),
      status,
      message,
    },
  );
}

pub fn emit_sftp_progress(app: &AppHandle, payload: SftpProgressPayload) {
  let _ = app.emit_all(SFTP_PROGRESS_EVENT_NAME, payload);
}
