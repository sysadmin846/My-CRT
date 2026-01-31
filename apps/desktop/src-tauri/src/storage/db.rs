use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use uuid::Uuid;

use crate::core::model::{ConnectionType, Protocol, SessionInfo, UpsertSessionPayload};

const TREE_SESSIONS: &str = "sessions";

#[derive(Clone)]
pub struct AppDb {
  db: sled::Db,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSession {
  id: String,
  name: String,
  host: String,
  port: u16,
  username: String,
  protocol: Protocol,
  folder_id: Option<String>,
  connection_type: Option<ConnectionType>,
  db_name: Option<String>,
  highlight_enabled: Option<bool>,
  terminal_foreground_override_enabled: Option<bool>,
}

impl From<StoredSession> for SessionInfo {
  fn from(value: StoredSession) -> Self {
    Self {
      id: value.id,
      name: value.name,
      host: value.host,
      port: value.port,
      username: value.username,
      protocol: value.protocol,
      folder_id: value.folder_id,
      connection_type: value.connection_type,
      db_name: value.db_name,
      highlight_enabled: value.highlight_enabled,
      terminal_foreground_override_enabled: value.terminal_foreground_override_enabled,
    }
  }
}

impl AppDb {
  pub fn open(app: &AppHandle) -> Result<Self, anyhow::Error> {
    let dir = app
      .path_resolver()
      .app_data_dir()
      .ok_or_else(|| anyhow::anyhow!("无法获取应用数据目录"))?;

    let path = ensure_dir(dir)?;
    let db = sled::open(path)?;
    Ok(Self { db })
  }

  pub fn list_sessions(&self) -> Result<Vec<SessionInfo>, anyhow::Error> {
    let tree = self.db.open_tree(TREE_SESSIONS)?;
    let mut items: Vec<SessionInfo> = vec![];

    for row in tree.iter() {
      let (_k, v) = row?;
      let stored: StoredSession = serde_json::from_slice(&v)?;
      items.push(stored.into());
    }

    items.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(items)
  }

  pub fn get_session(&self, session_id: &str) -> Result<Option<SessionInfo>, anyhow::Error> {
    let tree = self.db.open_tree(TREE_SESSIONS)?;
    let v = tree.get(session_id.as_bytes())?;
    let Some(v) = v else { return Ok(None) };
    let stored: StoredSession = serde_json::from_slice(&v)?;
    Ok(Some(stored.into()))
  }

  pub fn upsert_session(&self, payload: UpsertSessionPayload) -> Result<SessionInfo, anyhow::Error> {
    let tree = self.db.open_tree(TREE_SESSIONS)?;

    let id = payload.id.unwrap_or_else(|| format!("S_{}", Uuid::new_v4()));
    let stored = StoredSession {
      id: id.clone(),
      name: payload.name,
      host: payload.host,
      port: payload.port,
      username: payload.username,
      protocol: payload.protocol,
      folder_id: payload.folder_id,
      connection_type: payload.connection_type,
      db_name: payload.db_name,
      highlight_enabled: payload.highlight_enabled,
      terminal_foreground_override_enabled: payload.terminal_foreground_override_enabled,
    };

    tree.insert(id.as_bytes(), serde_json::to_vec(&stored)?)?;
    tree.flush()?;
    Ok(stored.into())
  }

  pub fn upsert_sessions_bulk(
    &self,
    payloads: Vec<UpsertSessionPayload>,
  ) -> Result<Vec<SessionInfo>, anyhow::Error> {
    let tree = self.db.open_tree(TREE_SESSIONS)?;
    let mut inserted: Vec<SessionInfo> = Vec::with_capacity(payloads.len());

    for payload in payloads {
      let id = payload.id.unwrap_or_else(|| format!("S_{}", Uuid::new_v4()));
      let stored = StoredSession {
        id: id.clone(),
        name: payload.name,
        host: payload.host,
        port: payload.port,
        username: payload.username,
        protocol: payload.protocol,
        folder_id: payload.folder_id,
        connection_type: payload.connection_type,
        db_name: payload.db_name,
        highlight_enabled: payload.highlight_enabled,
        terminal_foreground_override_enabled: payload.terminal_foreground_override_enabled,
      };
      tree.insert(id.as_bytes(), serde_json::to_vec(&stored)?)?;
      inserted.push(stored.into());
    }

    tree.flush()?;
    Ok(inserted)
  }

  pub fn delete_session(&self, session_id: &str) -> Result<(), anyhow::Error> {
    let tree = self.db.open_tree(TREE_SESSIONS)?;
    tree.remove(session_id.as_bytes())?;
    tree.flush()?;
    Ok(())
  }
}

fn ensure_dir(mut dir: PathBuf) -> Result<PathBuf, anyhow::Error> {
  dir.push("my-mobax");
  std::fs::create_dir_all(&dir)?;
  Ok(dir)
}
