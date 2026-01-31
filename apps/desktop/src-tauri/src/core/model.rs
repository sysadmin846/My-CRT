use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Protocol {
  Ssh,
  Telnet,
  Serial,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionType {
  NetworkDevice,
  LinuxHost,
  DbMysql,
  DbPostgres,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
  pub id: String,
  pub name: String,
  pub host: String,
  pub port: u16,
  pub username: String,
  pub protocol: Protocol,
  pub folder_id: Option<String>,
  pub connection_type: Option<ConnectionType>,
  pub db_name: Option<String>,
  pub highlight_enabled: Option<bool>,
  pub terminal_foreground_override_enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertSessionPayload {
  pub id: Option<String>,
  pub name: String,
  pub host: String,
  pub port: u16,
  pub username: String,
  pub protocol: Protocol,
  pub folder_id: Option<String>,
  pub connection_type: Option<ConnectionType>,
  pub db_name: Option<String>,
  pub highlight_enabled: Option<bool>,
  pub terminal_foreground_override_enabled: Option<bool>,
  pub password: Option<String>,
}
