use std::time::Duration;

use futures_util::StreamExt;
use serde::Serialize;
use tauri::State;
use sqlx::{Column, Connection, Row};

use crate::core::model::{ConnectionType, SessionInfo};
use crate::storage::keychain::KeychainStore;
use crate::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbQueryResponse {
  pub columns: Vec<String>,
  pub rows: Vec<Vec<String>>,
  pub truncated: bool,
  pub rows_affected: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbTableInfo {
  pub name: String,
  pub table_type: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbColumnInfo {
  pub name: String,
  pub data_type: String,
  pub nullable: bool,
  pub default_value: Option<String>,
  pub extra: Option<String>,
}

fn get_cached_or_keychain_password(state: &AppState, session_id: &str) -> Option<String> {
  if let Ok(cache) = state.password_cache.lock() {
    if let Some(password) = cache.get(session_id) {
      return Some(password.clone());
    }
  }

  match KeychainStore::get_password(session_id) {
    Ok(password) => {
      if let Ok(mut cache) = state.password_cache.lock() {
        cache.insert(session_id.to_string(), password.clone());
      }
      Some(password)
    }
    Err(_) => None,
  }
}

fn get_db_kind(session: &SessionInfo) -> Result<ConnectionType, String> {
  match session.connection_type {
    Some(ConnectionType::DbMysql) => Ok(ConnectionType::DbMysql),
    Some(ConnectionType::DbPostgres) => Ok(ConnectionType::DbPostgres),
    _ => Err("该会话不是数据库类型（请在会话编辑里选择数据库类型）".to_string()),
  }
}

fn normalize_db_name(raw: Option<&str>) -> Option<String> {
  let trimmed = raw.unwrap_or_default().trim();
  if trimmed.is_empty() { None } else { Some(trimmed.to_string()) }
}

fn quote_mysql_ident(raw: &str) -> String {
  let escaped = raw.replace('`', "``");
  format!("`{escaped}`")
}

fn quote_pg_ident(raw: &str) -> String {
  let escaped = raw.replace('"', "\"\"");
  format!("\"{escaped}\"")
}

fn looks_like_row_query(sql: &str) -> bool {
  let trimmed = sql.trim_start();
  if trimmed.is_empty() {
    return false;
  }
  let first = trimmed
    .split_whitespace()
    .next()
    .unwrap_or("")
    .trim_start_matches('(')
    .to_ascii_lowercase();
  matches!(
    first.as_str(),
    "select" | "show" | "describe" | "desc" | "explain" | "with"
  )
}

fn normalize_limit(limit: Option<u32>) -> usize {
  const DEFAULT_LIMIT: usize = 2000;
  const MAX_LIMIT: usize = 20000;

  match limit {
    Some(v) if v > 0 => usize::min(v as usize, MAX_LIMIT),
    _ => DEFAULT_LIMIT,
  }
}

fn mysql_cell_to_string(row: &sqlx::mysql::MySqlRow, idx: usize) -> String {
  if let Ok(v) = row.try_get::<Option<String>, _>(idx) {
    return v.unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<i64>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<i32>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<i16>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<u64>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<f64>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<bool>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<chrono::NaiveDateTime>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<chrono::NaiveDate>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<chrono::NaiveTime>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<Vec<u8>>, _>(idx) {
    return match v {
      Some(bytes) => format!("[binary {} bytes]", bytes.len()),
      None => "NULL".to_string(),
    };
  }

  "[unsupported]".to_string()
}

fn postgres_cell_to_string(row: &sqlx::postgres::PgRow, idx: usize) -> String {
  if let Ok(v) = row.try_get::<Option<String>, _>(idx) {
    return v.unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<i64>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<i32>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<i16>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<f64>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<bool>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<chrono::NaiveDateTime>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<chrono::NaiveDate>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<chrono::NaiveTime>, _>(idx) {
    return v.map(|x| x.to_string()).unwrap_or_else(|| "NULL".to_string());
  }
  if let Ok(v) = row.try_get::<Option<Vec<u8>>, _>(idx) {
    return match v {
      Some(bytes) => format!("[binary {} bytes]", bytes.len()),
      None => "NULL".to_string(),
    };
  }

  "[unsupported]".to_string()
}

async fn mysql_connect_with_db(
  session: &SessionInfo,
  password: &str,
  db_override: Option<&str>,
) -> Result<sqlx::mysql::MySqlConnection, String> {
  let mut opt = sqlx::mysql::MySqlConnectOptions::new()
    .host(session.host.as_str())
    .port(session.port)
    .username(session.username.as_str())
    .password(password);

  let db = normalize_db_name(db_override).or_else(|| normalize_db_name(session.db_name.as_deref()));
  if let Some(db) = db {
    opt = opt.database(&db);
  }

  sqlx::mysql::MySqlConnection::connect_with(&opt)
    .await
    .map_err(|e| format!("连接 MySQL 失败: {e}"))
}

async fn mysql_connect(session: &SessionInfo, password: &str) -> Result<sqlx::mysql::MySqlConnection, String> {
  mysql_connect_with_db(session, password, None).await
}

async fn postgres_connect_with_db(
  session: &SessionInfo,
  password: &str,
  db_override: Option<&str>,
) -> Result<sqlx::postgres::PgConnection, String> {
  let db = normalize_db_name(db_override)
    .or_else(|| normalize_db_name(session.db_name.as_deref()))
    .unwrap_or_else(|| session.username.clone());
  let opt = sqlx::postgres::PgConnectOptions::new()
    .host(session.host.as_str())
    .port(session.port)
    .username(session.username.as_str())
    .password(password)
    .database(db.as_str());

  sqlx::postgres::PgConnection::connect_with(&opt)
    .await
    .map_err(|e| format!("连接 PostgreSQL 失败: {e}"))
}

async fn postgres_connect(session: &SessionInfo, password: &str) -> Result<sqlx::postgres::PgConnection, String> {
  postgres_connect_with_db(session, password, None).await
}

#[tauri::command]
pub async fn db_test_connection(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
  let session = state
    .db
    .get_session(&session_id)
    .map_err(|e| format!("读取会话失败: {e}"))?
    .ok_or_else(|| "会话不存在".to_string())?;

  let kind = get_db_kind(&session)?;
  let password = get_cached_or_keychain_password(&state, &session_id)
    .ok_or_else(|| "未找到密码（请在会话中填写密码，保存后重试）".to_string())?;

  let connect_fut = async move {
    match kind {
      ConnectionType::DbMysql => {
        let _conn = mysql_connect(&session, &password).await?;
        Ok::<(), String>(())
      }
      ConnectionType::DbPostgres => {
        let _conn = postgres_connect(&session, &password).await?;
        Ok::<(), String>(())
      }
      _ => Err("该会话不是数据库类型".to_string()),
    }
  };

  tokio::time::timeout(Duration::from_secs(12), connect_fut)
    .await
    .map_err(|_| "连接超时（请检查网络/防火墙/端口）".to_string())?
}

#[tauri::command]
pub async fn db_list_databases(state: State<'_, AppState>, session_id: String) -> Result<Vec<String>, String> {
  let session = state
    .db
    .get_session(&session_id)
    .map_err(|e| format!("读取会话失败: {e}"))?
    .ok_or_else(|| "会话不存在".to_string())?;

  let kind = get_db_kind(&session)?;
  let password = get_cached_or_keychain_password(&state, &session_id)
    .ok_or_else(|| "未找到密码（请在会话中填写密码，保存后重试）".to_string())?;

  let fut = async move {
    match kind {
      ConnectionType::DbMysql => {
        let mut conn = mysql_connect_with_db(&session, &password, None).await?;
        let rows = sqlx::query("SHOW DATABASES")
          .fetch_all(&mut conn)
          .await
          .map_err(|e| format!("读取数据库列表失败: {e}"))?;
        let mut out: Vec<String> = vec![];
        for row in rows {
          if let Ok(name) = row.try_get::<String, _>(0) {
            let name = name.trim().to_string();
            if !name.is_empty() {
              out.push(name);
            }
          }
        }
        out.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));
        Ok::<Vec<String>, String>(out)
      }
      ConnectionType::DbPostgres => {
        let mut conn = postgres_connect_with_db(&session, &password, None).await?;
        let rows = sqlx::query("SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname")
          .fetch_all(&mut conn)
          .await
          .map_err(|e| format!("读取数据库列表失败: {e}"))?;
        let mut out: Vec<String> = vec![];
        for row in rows {
          if let Ok(name) = row.try_get::<String, _>(0) {
            let name = name.trim().to_string();
            if !name.is_empty() {
              out.push(name);
            }
          }
        }
        Ok::<Vec<String>, String>(out)
      }
      _ => Err("该会话不是数据库类型".to_string()),
    }
  };

  tokio::time::timeout(Duration::from_secs(20), fut)
    .await
    .map_err(|_| "读取数据库列表超时（请检查网络/权限）".to_string())?
}

#[tauri::command]
pub async fn db_list_schemas(
  state: State<'_, AppState>,
  session_id: String,
  database: Option<String>,
) -> Result<Vec<String>, String> {
  let session = state
    .db
    .get_session(&session_id)
    .map_err(|e| format!("读取会话失败: {e}"))?
    .ok_or_else(|| "会话不存在".to_string())?;

  let kind = get_db_kind(&session)?;
  let password = get_cached_or_keychain_password(&state, &session_id)
    .ok_or_else(|| "未找到密码（请在会话中填写密码，保存后重试）".to_string())?;

  let fut = async move {
    match kind {
      ConnectionType::DbMysql => Ok::<Vec<String>, String>(vec![]),
      ConnectionType::DbPostgres => {
        let db = normalize_db_name(database.as_deref())
          .or_else(|| normalize_db_name(session.db_name.as_deref()))
          .unwrap_or_else(|| session.username.clone());

        let mut conn = postgres_connect_with_db(&session, &password, Some(db.as_str())).await?;
        let rows = sqlx::query("SELECT schema_name FROM information_schema.schemata ORDER BY schema_name")
          .fetch_all(&mut conn)
          .await
          .map_err(|e| format!("读取 schema 列表失败: {e}"))?;
        let mut out: Vec<String> = vec![];
        for row in rows {
          if let Ok(name) = row.try_get::<String, _>(0) {
            let name = name.trim().to_string();
            if !name.is_empty() {
              out.push(name);
            }
          }
        }
        Ok::<Vec<String>, String>(out)
      }
      _ => Err("该会话不是数据库类型".to_string()),
    }
  };

  tokio::time::timeout(Duration::from_secs(20), fut)
    .await
    .map_err(|_| "读取 schema 列表超时（请检查网络/权限）".to_string())?
}

#[tauri::command]
pub async fn db_list_tables(
  state: State<'_, AppState>,
  session_id: String,
  database: Option<String>,
  schema: Option<String>,
) -> Result<Vec<DbTableInfo>, String> {
  let session = state
    .db
    .get_session(&session_id)
    .map_err(|e| format!("读取会话失败: {e}"))?
    .ok_or_else(|| "会话不存在".to_string())?;

  let kind = get_db_kind(&session)?;
  let password = get_cached_or_keychain_password(&state, &session_id)
    .ok_or_else(|| "未找到密码（请在会话中填写密码，保存后重试）".to_string())?;

  let fut = async move {
    match kind {
      ConnectionType::DbMysql => {
        let db = normalize_db_name(database.as_deref())
          .or_else(|| normalize_db_name(session.db_name.as_deref()))
          .ok_or_else(|| "请先选择数据库".to_string())?;

        let mut conn = mysql_connect_with_db(&session, &password, None).await?;
        let rows = sqlx::query("SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name")
          .bind(db.as_str())
          .fetch_all(&mut conn)
          .await
          .map_err(|e| format!("读取表列表失败: {e}"))?;

        let mut out: Vec<DbTableInfo> = vec![];
        for row in rows {
          let name = row.try_get::<String, _>(0).unwrap_or_default();
          if name.trim().is_empty() {
            continue;
          }
          let table_type = row.try_get::<String, _>(1).unwrap_or_else(|_| "UNKNOWN".to_string());
          out.push(DbTableInfo {
            name: name.trim().to_string(),
            table_type: table_type.trim().to_string(),
          });
        }
        Ok::<Vec<DbTableInfo>, String>(out)
      }
      ConnectionType::DbPostgres => {
        let db = normalize_db_name(database.as_deref())
          .or_else(|| normalize_db_name(session.db_name.as_deref()))
          .unwrap_or_else(|| session.username.clone());
        let schema = normalize_db_name(schema.as_deref()).unwrap_or_else(|| "public".to_string());

        let mut conn = postgres_connect_with_db(&session, &password, Some(db.as_str())).await?;
        let rows = sqlx::query(
          "SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name",
        )
        .bind(schema.as_str())
        .fetch_all(&mut conn)
        .await
        .map_err(|e| format!("读取表列表失败: {e}"))?;

        let mut out: Vec<DbTableInfo> = vec![];
        for row in rows {
          let name = row.try_get::<String, _>(0).unwrap_or_default();
          if name.trim().is_empty() {
            continue;
          }
          let table_type = row.try_get::<String, _>(1).unwrap_or_else(|_| "UNKNOWN".to_string());
          out.push(DbTableInfo {
            name: name.trim().to_string(),
            table_type: table_type.trim().to_string(),
          });
        }
        Ok::<Vec<DbTableInfo>, String>(out)
      }
      _ => Err("该会话不是数据库类型".to_string()),
    }
  };

  tokio::time::timeout(Duration::from_secs(25), fut)
    .await
    .map_err(|_| "读取表列表超时（请检查网络/权限）".to_string())?
}

#[tauri::command]
pub async fn db_list_columns(
  state: State<'_, AppState>,
  session_id: String,
  database: Option<String>,
  schema: Option<String>,
  table: String,
) -> Result<Vec<DbColumnInfo>, String> {
  let session = state
    .db
    .get_session(&session_id)
    .map_err(|e| format!("读取会话失败: {e}"))?
    .ok_or_else(|| "会话不存在".to_string())?;

  let kind = get_db_kind(&session)?;
  let password = get_cached_or_keychain_password(&state, &session_id)
    .ok_or_else(|| "未找到密码（请在会话中填写密码，保存后重试）".to_string())?;

  let table = table.trim().to_string();
  if table.is_empty() {
    return Err("表名不能为空".to_string());
  }

  let fut = async move {
    match kind {
      ConnectionType::DbMysql => {
        let db = normalize_db_name(database.as_deref())
          .or_else(|| normalize_db_name(session.db_name.as_deref()))
          .ok_or_else(|| "请先选择数据库".to_string())?;

        let mut conn = mysql_connect_with_db(&session, &password, None).await?;
        let rows = sqlx::query(
          "SELECT column_name, column_type, is_nullable, column_default, column_key, extra \
           FROM information_schema.columns \
           WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position",
        )
        .bind(db.as_str())
        .bind(table.as_str())
        .fetch_all(&mut conn)
        .await
        .map_err(|e| format!("读取字段列表失败: {e}"))?;

        let mut out: Vec<DbColumnInfo> = vec![];
        for row in rows {
          let name = row.try_get::<String, _>(0).unwrap_or_default();
          if name.trim().is_empty() {
            continue;
          }
          let data_type = row.try_get::<String, _>(1).unwrap_or_default();
          let is_nullable = row.try_get::<String, _>(2).unwrap_or_else(|_| "YES".to_string());
          let default_value = row.try_get::<Option<String>, _>(3).unwrap_or(None);
          let column_key = row.try_get::<String, _>(4).unwrap_or_default();
          let extra = row.try_get::<String, _>(5).unwrap_or_default();

          let mut extras: Vec<String> = vec![];
          if !column_key.trim().is_empty() {
            extras.push(column_key.trim().to_string());
          }
          if !extra.trim().is_empty() {
            extras.push(extra.trim().to_string());
          }

          out.push(DbColumnInfo {
            name: name.trim().to_string(),
            data_type: data_type.trim().to_string(),
            nullable: is_nullable.trim().eq_ignore_ascii_case("YES"),
            default_value: default_value.map(|v| v.trim().to_string()),
            extra: if extras.is_empty() { None } else { Some(extras.join(" ")) },
          });
        }
        Ok::<Vec<DbColumnInfo>, String>(out)
      }
      ConnectionType::DbPostgres => {
        let db = normalize_db_name(database.as_deref())
          .or_else(|| normalize_db_name(session.db_name.as_deref()))
          .unwrap_or_else(|| session.username.clone());
        let schema = normalize_db_name(schema.as_deref()).unwrap_or_else(|| "public".to_string());

        let mut conn = postgres_connect_with_db(&session, &password, Some(db.as_str())).await?;
        let rows = sqlx::query(
          "SELECT column_name, data_type, is_nullable, column_default \
           FROM information_schema.columns \
           WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position",
        )
        .bind(schema.as_str())
        .bind(table.as_str())
        .fetch_all(&mut conn)
        .await
        .map_err(|e| format!("读取字段列表失败: {e}"))?;

        let mut out: Vec<DbColumnInfo> = vec![];
        for row in rows {
          let name = row.try_get::<String, _>(0).unwrap_or_default();
          if name.trim().is_empty() {
            continue;
          }
          let data_type = row.try_get::<String, _>(1).unwrap_or_default();
          let is_nullable = row.try_get::<String, _>(2).unwrap_or_else(|_| "YES".to_string());
          let default_value = row.try_get::<Option<String>, _>(3).unwrap_or(None);
          out.push(DbColumnInfo {
            name: name.trim().to_string(),
            data_type: data_type.trim().to_string(),
            nullable: is_nullable.trim().eq_ignore_ascii_case("YES"),
            default_value: default_value.map(|v| v.trim().to_string()),
            extra: None,
          });
        }
        Ok::<Vec<DbColumnInfo>, String>(out)
      }
      _ => Err("该会话不是数据库类型".to_string()),
    }
  };

  tokio::time::timeout(Duration::from_secs(25), fut)
    .await
    .map_err(|_| "读取字段列表超时（请检查网络/权限）".to_string())?
}

#[tauri::command]
pub async fn db_preview_table(
  state: State<'_, AppState>,
  session_id: String,
  database: Option<String>,
  schema: Option<String>,
  table: String,
  limit: Option<u32>,
) -> Result<DbQueryResponse, String> {
  let session = state
    .db
    .get_session(&session_id)
    .map_err(|e| format!("读取会话失败: {e}"))?
    .ok_or_else(|| "会话不存在".to_string())?;

  let kind = get_db_kind(&session)?;
  let password = get_cached_or_keychain_password(&state, &session_id)
    .ok_or_else(|| "未找到密码（请在会话中填写密码，保存后重试）".to_string())?;

  let limit = normalize_limit(limit);
  let table = table.trim().to_string();
  if table.is_empty() {
    return Err("表名不能为空".to_string());
  }

  let fut = async move {
    match kind {
      ConnectionType::DbMysql => {
        let db = normalize_db_name(database.as_deref())
          .or_else(|| normalize_db_name(session.db_name.as_deref()))
          .ok_or_else(|| "请先选择数据库".to_string())?;

        let sql = format!(
          "SELECT * FROM {}.{} LIMIT {}",
          quote_mysql_ident(db.as_str()),
          quote_mysql_ident(table.as_str()),
          limit
        );

        let mut conn = mysql_connect_with_db(&session, &password, None).await?;
        let mut columns: Vec<String> = vec![];
        let mut rows: Vec<Vec<String>> = vec![];
        let mut truncated = false;

        let mut stream = sqlx::query(sql.as_str()).fetch(&mut conn);
        while let Some(item) = stream.next().await {
          let row = item.map_err(|e| format!("预览失败: {e}"))?;
          if columns.is_empty() {
            columns = row.columns().iter().map(|c| c.name().to_string()).collect();
          }
          if rows.len() >= limit {
            truncated = true;
            break;
          }
          let mut out: Vec<String> = Vec::with_capacity(row.len());
          for i in 0..row.len() {
            out.push(mysql_cell_to_string(&row, i));
          }
          rows.push(out);
        }

        Ok::<DbQueryResponse, String>(DbQueryResponse {
          columns,
          rows,
          truncated,
          rows_affected: None,
        })
      }
      ConnectionType::DbPostgres => {
        let db = normalize_db_name(database.as_deref())
          .or_else(|| normalize_db_name(session.db_name.as_deref()))
          .unwrap_or_else(|| session.username.clone());
        let schema = normalize_db_name(schema.as_deref()).unwrap_or_else(|| "public".to_string());

        let sql = format!(
          "SELECT * FROM {}.{} LIMIT {}",
          quote_pg_ident(schema.as_str()),
          quote_pg_ident(table.as_str()),
          limit
        );

        let mut conn = postgres_connect_with_db(&session, &password, Some(db.as_str())).await?;
        let mut columns: Vec<String> = vec![];
        let mut rows: Vec<Vec<String>> = vec![];
        let mut truncated = false;

        let mut stream = sqlx::query(sql.as_str()).fetch(&mut conn);
        while let Some(item) = stream.next().await {
          let row = item.map_err(|e| format!("预览失败: {e}"))?;
          if columns.is_empty() {
            columns = row.columns().iter().map(|c| c.name().to_string()).collect();
          }
          if rows.len() >= limit {
            truncated = true;
            break;
          }
          let mut out: Vec<String> = Vec::with_capacity(row.len());
          for i in 0..row.len() {
            out.push(postgres_cell_to_string(&row, i));
          }
          rows.push(out);
        }

        Ok::<DbQueryResponse, String>(DbQueryResponse {
          columns,
          rows,
          truncated,
          rows_affected: None,
        })
      }
      _ => Err("该会话不是数据库类型".to_string()),
    }
  };

  tokio::time::timeout(Duration::from_secs(60), fut)
    .await
    .map_err(|_| "预览超时（请检查网络/权限）".to_string())?
}

#[tauri::command]
pub async fn db_query(
  state: State<'_, AppState>,
  session_id: String,
  sql: String,
  limit: Option<u32>,
) -> Result<DbQueryResponse, String> {
  let session = state
    .db
    .get_session(&session_id)
    .map_err(|e| format!("读取会话失败: {e}"))?
    .ok_or_else(|| "会话不存在".to_string())?;

  let kind = get_db_kind(&session)?;
  let password = get_cached_or_keychain_password(&state, &session_id)
    .ok_or_else(|| "未找到密码（请在会话中填写密码，保存后重试）".to_string())?;

  let sql_trimmed = sql.trim();
  if sql_trimmed.is_empty() {
    return Err("SQL 不能为空".to_string());
  }

  let limit = normalize_limit(limit);
  let want_rows = looks_like_row_query(sql_trimmed);

  let run_fut = async move {
    match kind {
      ConnectionType::DbMysql => {
        let mut conn = mysql_connect(&session, &password).await?;
        if !want_rows {
          let result = sqlx::query(sql_trimmed)
            .execute(&mut conn)
            .await
            .map_err(|e| format!("执行失败: {e}"))?;
          return Ok::<DbQueryResponse, String>(DbQueryResponse {
            columns: vec![],
            rows: vec![],
            truncated: false,
            rows_affected: Some(result.rows_affected()),
          });
        }

        let mut columns: Vec<String> = vec![];
        let mut rows: Vec<Vec<String>> = vec![];
        let mut truncated = false;

        let mut stream = sqlx::query(sql_trimmed).fetch(&mut conn);
        while let Some(item) = stream.next().await {
          let row = item.map_err(|e| format!("查询失败: {e}"))?;
          if columns.is_empty() {
            columns = row.columns().iter().map(|c| c.name().to_string()).collect();
          }
          if rows.len() >= limit {
            truncated = true;
            break;
          }
          let mut out: Vec<String> = Vec::with_capacity(row.len());
          for i in 0..row.len() {
            out.push(mysql_cell_to_string(&row, i));
          }
          rows.push(out);
        }

        Ok::<DbQueryResponse, String>(DbQueryResponse {
          columns,
          rows,
          truncated,
          rows_affected: None,
        })
      }
      ConnectionType::DbPostgres => {
        let mut conn = postgres_connect(&session, &password).await?;
        if !want_rows {
          let result = sqlx::query(sql_trimmed)
            .execute(&mut conn)
            .await
            .map_err(|e| format!("执行失败: {e}"))?;
          return Ok::<DbQueryResponse, String>(DbQueryResponse {
            columns: vec![],
            rows: vec![],
            truncated: false,
            rows_affected: Some(result.rows_affected()),
          });
        }

        let mut columns: Vec<String> = vec![];
        let mut rows: Vec<Vec<String>> = vec![];
        let mut truncated = false;

        let mut stream = sqlx::query(sql_trimmed).fetch(&mut conn);
        while let Some(item) = stream.next().await {
          let row = item.map_err(|e| format!("查询失败: {e}"))?;
          if columns.is_empty() {
            columns = row.columns().iter().map(|c| c.name().to_string()).collect();
          }
          if rows.len() >= limit {
            truncated = true;
            break;
          }
          let mut out: Vec<String> = Vec::with_capacity(row.len());
          for i in 0..row.len() {
            out.push(postgres_cell_to_string(&row, i));
          }
          rows.push(out);
        }

        Ok::<DbQueryResponse, String>(DbQueryResponse {
          columns,
          rows,
          truncated,
          rows_affected: None,
        })
      }
      _ => Err("该会话不是数据库类型".to_string()),
    }
  };

  tokio::time::timeout(Duration::from_secs(60), run_fut)
    .await
    .map_err(|_| "查询超时（请检查 SQL 或网络）".to_string())?
}
