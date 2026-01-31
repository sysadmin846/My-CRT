use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::core::model::{ConnectionType, Protocol, UpsertSessionPayload};
use crate::AppState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecureCrtKeywordListInfo {
  pub file_name: String,
  pub list_name: String,
  pub match_case: bool,
  pub rule_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecureCrtScanResult {
  pub resolved_config_dir: String,
  pub sessions_total: usize,
  pub ssh_sessions: usize,
  pub keyword_lists: Vec<SecureCrtKeywordListInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedHighlightRule {
  pub source: String,
  pub name: String,
  pub pattern: String,
  pub color: String,
  pub enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecureCrtImportResult {
  pub resolved_config_dir: String,
  pub sessions_imported: usize,
  pub sessions_skipped: usize,
  pub sessions_skipped_non_ssh: usize,
  pub highlight_rules: Vec<ImportedHighlightRule>,
}

#[tauri::command]
pub async fn securecrt_scan(config_dir: String) -> Result<SecureCrtScanResult, String> {
  let input = PathBuf::from(config_dir);
  tauri::async_runtime::spawn_blocking(move || {
    let resolved = resolve_config_dir(&input)?;

    let sessions_dir = resolved.join("Sessions");
    let mut session_files: Vec<PathBuf> = vec![];
    collect_files_recursively(&sessions_dir, &mut session_files)?;

    let mut sessions_total = 0usize;
    let mut ssh_sessions = 0usize;
    for path in session_files {
      if is_folder_data_ini(&path) {
        continue;
      }
      if path.extension().and_then(|s| s.to_str()) != Some("ini") {
        continue;
      }
      sessions_total += 1;

      let text = read_text_lossy(&path)?;
      let parsed = parse_session_ini(&text);
      if parsed.protocol.as_deref() != Some("SSH2") {
        continue;
      }
      let host = parsed.host.unwrap_or_default();
      if host.trim().is_empty() {
        continue;
      }
      ssh_sessions += 1;
    }

    let keywords_dir = resolved.join("keywords");
    let mut keyword_files: Vec<PathBuf> = vec![];
    collect_files_flat(&keywords_dir, &mut keyword_files)?;

    let mut keyword_lists: Vec<SecureCrtKeywordListInfo> = vec![];
    for path in keyword_files {
      if path.extension().and_then(|s| s.to_str()) != Some("ini") {
        continue;
      }
      let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_string();
      if file_name.is_empty() {
        continue;
      }

      let text = read_text_lossy(&path)?;
      let parsed = parse_keyword_file(&text);
      keyword_lists.push(SecureCrtKeywordListInfo {
        file_name,
        list_name: parsed.list_name,
        match_case: parsed.match_case,
        rule_count: parsed.rules.len(),
      });
    }

    keyword_lists.sort_by(|a, b| a.file_name.cmp(&b.file_name));

    Ok(SecureCrtScanResult {
      resolved_config_dir: resolved.to_string_lossy().to_string(),
      sessions_total,
      ssh_sessions,
      keyword_lists,
    })
  })
  .await
  .map_err(|e| format!("扫描失败: {e}"))?
}

#[tauri::command]
pub async fn securecrt_import(
  state: State<'_, AppState>,
  config_dir: String,
  keyword_files: Vec<String>,
) -> Result<SecureCrtImportResult, String> {
  let db = state.db.clone();
  let input = PathBuf::from(config_dir);

  tauri::async_runtime::spawn_blocking(move || {
    let resolved = resolve_config_dir(&input)?;
    let sessions_dir = resolved.join("Sessions");

    let mut session_files: Vec<PathBuf> = vec![];
    collect_files_recursively(&sessions_dir, &mut session_files)?;

    let existing = db.list_sessions().map_err(|e| format!("读取已有会话失败: {e}"))?;
    let mut existing_keys: HashSet<String> = HashSet::with_capacity(existing.len());
    for s in existing {
      existing_keys.insert(session_key(&s.name, &s.host, s.port, &s.username, &s.protocol, s.folder_id.as_deref()));
    }

    let mut payloads: Vec<UpsertSessionPayload> = vec![];
    let mut sessions_skipped = 0usize;
    let mut sessions_skipped_non_ssh = 0usize;

    for path in session_files {
      if is_folder_data_ini(&path) {
        continue;
      }
      if path.extension().and_then(|s| s.to_str()) != Some("ini") {
        continue;
      }

      let text = read_text_lossy(&path)?;
      let parsed = parse_session_ini(&text);
      if parsed.protocol.as_deref() != Some("SSH2") {
        sessions_skipped_non_ssh += 1;
        continue;
      }

      let host = parsed.host.unwrap_or_default().trim().to_string();
      if host.is_empty() {
        sessions_skipped += 1;
        continue;
      }

      let username = parsed
        .username
        .unwrap_or_default()
        .trim()
        .to_string();
      let username = if username.is_empty() { "root".to_string() } else { username };

      let port = parsed
        .ssh_port_hex
        .as_deref()
        .and_then(|hex| u16::from_str_radix(hex.trim(), 16).ok())
        .unwrap_or(22);

      let (name, folder_id) = session_name_and_folder(&path, &sessions_dir);
      let protocol = Protocol::Ssh;
      let key = session_key(&name, &host, port, &username, &protocol, folder_id.as_deref());
      if existing_keys.contains(&key) {
        sessions_skipped += 1;
        continue;
      }
      existing_keys.insert(key);

      payloads.push(UpsertSessionPayload {
        id: None,
        name,
        host,
        port,
        username,
        protocol,
        folder_id,
        connection_type: Some(ConnectionType::NetworkDevice),
        db_name: None,
        highlight_enabled: Some(true),
        terminal_foreground_override_enabled: Some(true),
        password: None,
      });
    }

    if !payloads.is_empty() {
      db.upsert_sessions_bulk(payloads.clone())
        .map_err(|e| format!("批量保存会话失败: {e}"))?;
    }

    let highlight_rules = import_highlight_rules(&resolved, &keyword_files)?;

    Ok(SecureCrtImportResult {
      resolved_config_dir: resolved.to_string_lossy().to_string(),
      sessions_imported: payloads.len(),
      sessions_skipped,
      sessions_skipped_non_ssh,
      highlight_rules,
    })
  })
  .await
  .map_err(|e| format!("导入失败: {e}"))?
}

fn resolve_config_dir(input: &Path) -> Result<PathBuf, String> {
  let direct = input.to_path_buf();
  if direct.join("Sessions").is_dir() && direct.join("keywords").is_dir() {
    return Ok(direct);
  }

  let nested = input.join("Config");
  if nested.join("Sessions").is_dir() && nested.join("keywords").is_dir() {
    return Ok(nested);
  }

  Err("未找到 SecureCRT Config 目录（需要包含 Sessions/ 和 keywords/）".to_string())
}

fn collect_files_recursively(dir: &Path, out: &mut Vec<PathBuf>) -> Result<(), String> {
  let entries = std::fs::read_dir(dir).map_err(|e| format!("读取目录失败: {} ({})", dir.display(), e))?;
  for entry in entries {
    let entry = entry.map_err(|e| format!("读取目录项失败: {} ({})", dir.display(), e))?;
    let path = entry.path();
    if path.is_dir() {
      collect_files_recursively(&path, out)?;
    } else {
      out.push(path);
    }
  }
  Ok(())
}

fn collect_files_flat(dir: &Path, out: &mut Vec<PathBuf>) -> Result<(), String> {
  let entries = std::fs::read_dir(dir).map_err(|e| format!("读取目录失败: {} ({})", dir.display(), e))?;
  for entry in entries {
    let entry = entry.map_err(|e| format!("读取目录项失败: {} ({})", dir.display(), e))?;
    let path = entry.path();
    if path.is_file() {
      out.push(path);
    }
  }
  Ok(())
}

fn is_folder_data_ini(path: &Path) -> bool {
  path.file_name().and_then(|s| s.to_str()) == Some("__FolderData__.ini")
}

fn read_text_lossy(path: &Path) -> Result<String, String> {
  let bytes = std::fs::read(path).map_err(|e| format!("读取文件失败: {} ({})", path.display(), e))?;
  Ok(String::from_utf8_lossy(&bytes).to_string())
}

#[derive(Debug, Clone, Default)]
struct ParsedSessionIni {
  protocol: Option<String>,
  host: Option<String>,
  username: Option<String>,
  ssh_port_hex: Option<String>,
}

fn parse_session_ini(text: &str) -> ParsedSessionIni {
  let mut out = ParsedSessionIni::default();
  let text = text.strip_prefix('\u{feff}').unwrap_or(text);

  for raw in text.lines() {
    let line = raw.trim_end_matches('\r');
    let line = line.strip_prefix('\u{feff}').unwrap_or(line);
    if let Some(v) = line.strip_prefix("S:\"Protocol Name\"=") {
      out.protocol = Some(v.trim().to_string());
      continue;
    }
    if let Some(v) = line.strip_prefix("S:\"Hostname\"=") {
      out.host = Some(v.trim().to_string());
      continue;
    }
    if let Some(v) = line.strip_prefix("S:\"HostName\"=") {
      out.host = Some(v.trim().to_string());
      continue;
    }
    if let Some(v) = line.strip_prefix("S:\"Username\"=") {
      out.username = Some(v.trim().to_string());
      continue;
    }
    if let Some(v) = line.strip_prefix("D:\"[SSH2] Port\"=") {
      // SecureCRT ini 的端口一般是 8 位十六进制（例如 00000016 -> 22）
      out.ssh_port_hex = Some(v.trim().to_string());
      continue;
    }
  }

  out
}

fn session_name_and_folder(path: &Path, sessions_dir: &Path) -> (String, Option<String>) {
  let rel = path.strip_prefix(sessions_dir).unwrap_or(path);
  let name = rel
    .file_stem()
    .and_then(|s| s.to_str())
    .unwrap_or("未命名")
    .to_string();

  let parent = rel.parent().unwrap_or(Path::new(""));
  let mut parts: Vec<String> = vec![];
  for comp in parent.components() {
    if let Component::Normal(os) = comp {
      parts.push(os.to_string_lossy().to_string());
    }
  }
  let folder_id = if parts.is_empty() { None } else { Some(parts.join("/")) };

  (name, folder_id)
}

fn session_key(
  name: &str,
  host: &str,
  port: u16,
  username: &str,
  protocol: &Protocol,
  folder_id: Option<&str>,
) -> String {
  let folder = folder_id.unwrap_or("");
  format!("{}|{}|{}|{}|{:?}|{}", folder, name, host, port, protocol, username)
}

#[derive(Debug, Clone)]
struct ParsedKeywordFile {
  list_name: String,
  match_case: bool,
  rules: Vec<ParsedKeywordRule>,
}

#[derive(Debug, Clone)]
struct ParsedKeywordRule {
  pattern: String,
  color_raw: String,
  enabled: bool,
}

fn parse_keyword_file(text: &str) -> ParsedKeywordFile {
  let mut list_name: String = "SecureCRT".to_string();
  let mut match_case = false;

  let mut start_v3: Option<usize> = None;
  let mut start_v2: Option<usize> = None;
  let lines: Vec<&str> = text.lines().collect();

  for (idx, raw) in lines.iter().enumerate() {
    let line = raw.trim_end_matches('\r');
    let line = line.strip_prefix('\u{feff}').unwrap_or(line);
    if let Some(v) = line.strip_prefix("S:\"List Name\"=") {
      let v = v.trim();
      if !v.is_empty() {
        list_name = v.to_string();
      }
      continue;
    }
    if let Some(v) = line.strip_prefix("D:\"Match Case\"=") {
      match_case = v.trim() != "00000000";
      continue;
    }
    if line.starts_with("Z:\"Keyword List V3\"") {
      start_v3 = Some(idx + 1);
      continue;
    }
    if line.starts_with("Z:\"Keyword List V2\"") {
      start_v2 = Some(idx + 1);
      continue;
    }
  }

  let start = start_v3.or(start_v2).unwrap_or(lines.len());
  let mut rules: Vec<ParsedKeywordRule> = vec![];
  for raw in lines.iter().skip(start) {
    let line = raw.trim_end_matches('\r');
    let line = line.strip_prefix('\u{feff}').unwrap_or(line);
    let trimmed = line.trim_start();
    if trimmed.starts_with("Z:\"") {
      break;
    }
    if let Some((pattern, color_raw, enabled)) = parse_keyword_rule_line(trimmed) {
      rules.push(ParsedKeywordRule {
        pattern,
        color_raw,
        enabled,
      });
    }
  }

  ParsedKeywordFile {
    list_name,
    match_case,
    rules,
  }
}

fn parse_keyword_rule_line(line: &str) -> Option<(String, String, bool)> {
  let mut chars = line.chars().peekable();
  if chars.next()? != '"' {
    return None;
  }

  let mut pattern = String::new();
  while let Some(c) = chars.next() {
    if c == '"' {
      if let Some('"') = chars.peek().copied() {
        // SecureCRT 用 "" 表示在字符串里出现一个 "
        chars.next();
        pattern.push('"');
        // 一些配置会用 "" 作为“字符串以引号结尾”的结尾写法（即：最后一个 " 同时充当结束符）
        if matches!(chars.peek().copied(), Some(',') | None) {
          break;
        }
        continue;
      }
      break;
    }
    pattern.push(c);
  }

  let rest: String = chars.collect();
  let rest = rest.trim_start();
  let rest = rest.strip_prefix(',')?.trim_start();
  let parts: Vec<&str> = rest.split(',').map(|s| s.trim()).collect();
  if parts.len() < 2 {
    return None;
  }

  let color_raw = parts[0].to_string();
  let enabled_raw = parts[1];
  let enabled = enabled_raw != "00000000";
  Some((pattern, color_raw, enabled))
}

fn securecrt_color_to_hex(color_raw: &str) -> Option<String> {
  let hex: String = color_raw
    .chars()
    .filter(|c| c.is_ascii_hexdigit())
    .collect();
  let hex = hex.to_ascii_lowercase();
  let hex6 = if hex.len() >= 6 {
    &hex[hex.len() - 6..]
  } else {
    return None;
  };

  // SecureCRT 的颜色常见为 00bbggrr（BGR），转换为 #rrggbb
  let b = &hex6[0..2];
  let g = &hex6[2..4];
  let r = &hex6[4..6];
  Some(format!("#{r}{g}{b}"))
}

fn import_highlight_rules(
  resolved_config_dir: &Path,
  keyword_files: &[String],
) -> Result<Vec<ImportedHighlightRule>, String> {
  let keywords_dir = resolved_config_dir.join("keywords");
  let mut imported: Vec<ImportedHighlightRule> = vec![];

  for file in keyword_files {
    if file.contains('/') || file.contains('\\') {
      return Err(format!("非法的关键字文件名: {file}"));
    }
    let path = keywords_dir.join(file);
    let text = read_text_lossy(&path)?;
    let parsed = parse_keyword_file(&text);

    for rule in parsed.rules {
      let Some(color) = securecrt_color_to_hex(&rule.color_raw) else {
        continue;
      };

      let pattern = if parsed.match_case {
        rule.pattern
      } else {
        // JS 侧会解析 /.../i 形式的 flags
        format!("/{}/i", rule.pattern)
      };

      imported.push(ImportedHighlightRule {
        source: file.to_string(),
        name: parsed.list_name.clone(),
        pattern,
        color,
        enabled: rule.enabled,
      });
    }
  }

  Ok(imported)
}
