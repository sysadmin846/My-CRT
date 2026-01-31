use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use crossbeam_channel::{Receiver, Sender};
use serde::Serialize;
use ssh2::{CheckResult, KnownHostFileKind, Session};

use crate::core::events::{emit_data, emit_sftp_progress, emit_status, SftpDirection, SftpProgressPayload, TerminalStatus};
use crate::core::model::{ConnectionType, SessionInfo};

pub enum WorkerCommand {
  Write(String),
  Resize { cols: u16, rows: u16 },
  Disconnect,
  Ping,
  SftpRealpath {
    path: String,
    resp: Sender<Result<String, String>>,
  },
  SftpList {
    path: String,
    resp: Sender<Result<Vec<RemoteFileEntry>, String>>,
  },
  SftpDelete {
    path: String,
    is_dir: bool,
    resp: Sender<Result<(), String>>,
  },
  SftpDownload {
    remote_path: String,
    local_path: String,
    resp: Sender<Result<(), String>>,
  },
  SftpUpload {
    local_path: String,
    remote_path: String,
    resp: Sender<Result<(), String>>,
  },
}

pub struct SshWorker {
  pub tx: Sender<WorkerCommand>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteFileEntry {
  pub name: String,
  pub path: String,
  pub is_dir: bool,
  pub size: Option<u64>,
  pub mtime: Option<u64>,
  pub perm: Option<u32>,
}

pub fn spawn_ssh_worker(
  app: tauri::AppHandle,
  session: SessionInfo,
  password: Option<String>,
  initial_cols: u16,
  initial_rows: u16,
) -> Result<SshWorker, anyhow::Error> {
  let (tx, rx) = crossbeam_channel::unbounded::<WorkerCommand>();

  let session_id = session.id.clone();
  thread::spawn(move || {
    let result = run_worker(app.clone(), session, password, initial_cols, initial_rows, rx);
    if let Err(e) = result {
      emit_status(&app, &session_id, TerminalStatus::Error, Some(e.to_string()));
      log::error!("ssh worker error: {e}");
    }
  });

  Ok(SshWorker { tx })
}

fn run_worker(
  app: tauri::AppHandle,
  session: SessionInfo,
  password: Option<String>,
  initial_cols: u16,
  initial_rows: u16,
  rx: Receiver<WorkerCommand>,
) -> Result<(), anyhow::Error> {
  emit_status(
    &app,
    &session.id,
    TerminalStatus::Connecting,
    Some("DNS 解析中...".to_string()),
  );

  let addrs: Vec<_> = (session.host.as_str(), session.port)
    .to_socket_addrs()?
    .collect();
  if addrs.is_empty() {
    return Err(anyhow::anyhow!("DNS 解析失败：未找到可用地址"));
  }

  let connect_timeout = Duration::from_secs(8);
  let mut last_err: Option<std::io::Error> = None;
  let mut tcp: Option<TcpStream> = None;
  for addr in addrs {
    emit_status(
      &app,
      &session.id,
      TerminalStatus::Connecting,
      Some(format!("TCP 连接中... {addr}")),
    );
    match TcpStream::connect_timeout(&addr, connect_timeout) {
      Ok(s) => {
        let _ = s.set_nodelay(true);
        tcp = Some(s);
        break;
      }
      Err(e) => {
        last_err = Some(e);
      }
    }
  }
  let tcp = tcp.ok_or_else(|| {
    let detail = last_err
      .as_ref()
      .map(|e| e.to_string())
      .unwrap_or_else(|| "unknown".to_string());
    anyhow::anyhow!("TCP 连接失败（超时 {}s）：{detail}", connect_timeout.as_secs())
  })?;

  emit_status(
    &app,
    &session.id,
    TerminalStatus::Connecting,
    Some("SSH 握手中...".to_string()),
  );
  let mut sess = Session::new()?;
  sess.set_tcp_stream(tcp);
  // 连接建立阶段使用阻塞模式，避免 libssh2 在非阻塞模式下返回 WouldBlock（EAGAIN）。
  sess.set_blocking(true);
  // 为阻塞调用设置超时，避免部分设备在握手/认证阶段无限卡住导致 UI 一直显示“连接中”。
  sess.set_timeout(20_000);
  sess.handshake()?;

  emit_status(
    &app,
    &session.id,
    TerminalStatus::Connecting,
    Some("主机指纹校验中...".to_string()),
  );
  // 主机指纹校验：TOFU（首次连接自动写入 known_hosts，后续强校验）
  verify_or_record_host_key(&app, &sess, &session)?;

  emit_status(
    &app,
    &session.id,
    TerminalStatus::Connecting,
    Some("认证中...".to_string()),
  );
  let password = password.ok_or_else(|| anyhow::anyhow!("未找到密码（请在会话中填写密码，保存后重试）"))?;
  sess.userauth_password(session.username.as_str(), &password)?;

  if !sess.authenticated() {
    return Err(anyhow::anyhow!("认证失败"));
  }

  emit_status(
    &app,
    &session.id,
    TerminalStatus::Connecting,
    Some("打开会话通道中...".to_string()),
  );
  let mut channel = sess.channel_session()?;

  // xterm.js 默认兼容的 TERM；部分网络设备对 TERM 更挑剔，做一个轻量的候选回退。
  let pty_candidates: &[&str] = match session.connection_type {
    Some(ConnectionType::NetworkDevice) => &["vt100", "xterm", "xterm-256color"],
    _ => &["xterm-256color", "xterm", "vt100"],
  };
  let mut pty_ok = false;
  let mut pty_last_err: Option<anyhow::Error> = None;
  for term in pty_candidates {
    emit_status(
      &app,
      &session.id,
      TerminalStatus::Connecting,
      Some(format!("申请 PTY ({term})...")),
    );
    match channel.request_pty(term, None, Some((initial_cols as u32, initial_rows as u32, 0, 0))) {
      Ok(()) => {
        pty_ok = true;
        break;
      }
      Err(e) => {
        pty_last_err = Some(e.into());
      }
    }
  }
  if !pty_ok {
    return Err(pty_last_err.unwrap_or_else(|| anyhow::anyhow!("申请 PTY 失败")));
  }

  emit_status(
    &app,
    &session.id,
    TerminalStatus::Connecting,
    Some("启动 Shell 中...".to_string()),
  );
  channel.shell()?;

  // SFTP 仅在需要文件面板时才初始化；部分网络设备不支持 SFTP，提前初始化会导致连接变慢或卡住。
  let mut sftp: Option<ssh2::Sftp> = None;

  // 进入读写循环后再切为非阻塞模式：read() 在无数据时会返回 WouldBlock，便于轮询处理输入消息
  sess.set_blocking(false);

  emit_status(&app, &session.id, TerminalStatus::Connected, None);

  let mut read_buf = [0u8; 8192];

  loop {
    // 处理控制消息
    while let Ok(cmd) = rx.try_recv() {
      match cmd {
        WorkerCommand::Write(data) => {
          let _ = channel.write_all(data.as_bytes());
          let _ = channel.flush();
        }
        WorkerCommand::Resize { cols, rows } => {
          let _ = channel.request_pty_size(cols as u32, rows as u32, None, None);
        }
        WorkerCommand::Disconnect => {
          let _ = channel.close();
          emit_status(&app, &session.id, TerminalStatus::Disconnected, None);
          return Ok(());
        }
        WorkerCommand::Ping => {
          // 用于 SessionManager 侧探测连接是否仍然存活；无需任何操作
        }
        WorkerCommand::SftpRealpath { path, resp } => {
          if session.connection_type != Some(ConnectionType::LinuxHost) {
            let _ = resp.send(Err("该会话类型不支持文件面板".to_string()));
            continue;
          }
          let requested = path.trim();
          let requested = if requested.is_empty() { "." } else { requested };
          sess.set_blocking(true);
          if sftp.is_none() {
            sftp = Some(sess.sftp()?);
          }
          let result = sftp
            .as_ref()
            .expect("sftp initialized")
            .realpath(Path::new(requested))
            .map(|p| p.to_string_lossy().to_string())
            .map_err(|e| e.to_string());
          sess.set_blocking(false);
          let _ = resp.send(result);
        }
        WorkerCommand::SftpList { path, resp } => {
          if session.connection_type != Some(ConnectionType::LinuxHost) {
            let _ = resp.send(Err("该会话类型不支持文件面板".to_string()));
            continue;
          }
          sess.set_blocking(true);
          if sftp.is_none() {
            sftp = Some(sess.sftp()?);
          }
          let result = list_dir(sftp.as_ref().expect("sftp initialized"), &path);
          sess.set_blocking(false);
          let _ = resp.send(result.map_err(|e| e.to_string()));
        }
        WorkerCommand::SftpDelete { path, is_dir, resp } => {
          if session.connection_type != Some(ConnectionType::LinuxHost) {
            let _ = resp.send(Err("该会话类型不支持文件面板".to_string()));
            continue;
          }
          sess.set_blocking(true);
          sess.set_timeout(60_000);
          if sftp.is_none() {
            sftp = Some(sess.sftp()?);
          }
          let result = delete_path(sftp.as_ref().expect("sftp initialized"), &path, is_dir);
          sess.set_timeout(20_000);
          sess.set_blocking(false);
          let _ = resp.send(result.map_err(|e| e.to_string()));
        }
        WorkerCommand::SftpDownload {
          remote_path,
          local_path,
          resp,
        } => {
          if session.connection_type != Some(ConnectionType::LinuxHost) {
            let _ = resp.send(Err("该会话类型不支持文件面板".to_string()));
            continue;
          }
          sess.set_blocking(true);
          // 文件传输可能持续较久（尤其是大文件或网络抖动），避免沿用握手阶段较短的超时导致中途失败。
          sess.set_timeout(300_000);
          if sftp.is_none() {
            sftp = Some(sess.sftp()?);
          }
          let result = download_file(
            &app,
            &session.id,
            sftp.as_ref().expect("sftp initialized"),
            &remote_path,
            &local_path,
          );
          sess.set_timeout(20_000);
          sess.set_blocking(false);
          let _ = resp.send(result.map_err(|e| e.to_string()));
        }
        WorkerCommand::SftpUpload {
          local_path,
          remote_path,
          resp,
        } => {
          if session.connection_type != Some(ConnectionType::LinuxHost) {
            let _ = resp.send(Err("该会话类型不支持文件面板".to_string()));
            continue;
          }
          sess.set_blocking(true);
          // 文件传输可能持续较久（尤其是大文件或网络抖动），避免沿用握手阶段较短的超时导致中途失败。
          sess.set_timeout(300_000);
          if sftp.is_none() {
            sftp = Some(sess.sftp()?);
          }
          let result = upload_file(
            &app,
            &session.id,
            sftp.as_ref().expect("sftp initialized"),
            &local_path,
            &remote_path,
          );
          sess.set_timeout(20_000);
          sess.set_blocking(false);
          let _ = resp.send(result.map_err(|e| e.to_string()));
        }
      }
    }

    // 读取远端输出
    match channel.read(&mut read_buf) {
      Ok(0) => {
        // 没有更多数据；如果远端已关闭则退出
        if channel.eof() {
          emit_status(&app, &session.id, TerminalStatus::Disconnected, None);
          return Ok(());
        }
      }
      Ok(n) => {
        let data = String::from_utf8_lossy(&read_buf[..n]).to_string();
        emit_data(&app, &session.id, data);
      }
      Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
        // 没有数据，正常轮询
      }
      Err(err) => {
        emit_status(&app, &session.id, TerminalStatus::Error, Some(err.to_string()));
        return Err(err.into());
      }
    }

    thread::sleep(Duration::from_millis(10));
  }
}

fn list_dir(sftp: &ssh2::Sftp, path: &str) -> Result<Vec<RemoteFileEntry>, anyhow::Error> {
  let path = if path.trim().is_empty() { "/" } else { path };
  let entries = sftp.readdir(Path::new(path))?;
  let mut items: Vec<RemoteFileEntry> = vec![];

  for (p, stat) in entries {
    let name = p
      .file_name()
      .and_then(|s| s.to_str())
      .unwrap_or("")
      .to_string();
    if name.is_empty() {
      continue;
    }

    let full_path = p.to_string_lossy().to_string();
    let is_dir = stat
      .perm
      .map(|perm| (perm & 0o040000) != 0)
      .unwrap_or(false);

    items.push(RemoteFileEntry {
      name,
      path: full_path,
      is_dir,
      size: stat.size,
      mtime: stat.mtime,
      perm: stat.perm,
    });
  }

  items.sort_by(|a, b| {
    if a.is_dir == b.is_dir {
      a.name.cmp(&b.name)
    } else if a.is_dir {
      std::cmp::Ordering::Less
    } else {
      std::cmp::Ordering::Greater
    }
  });

  Ok(items)
}

fn delete_path(sftp: &ssh2::Sftp, path: &str, is_dir: bool) -> Result<(), anyhow::Error> {
  let path = path.trim();
  if path.is_empty() {
    return Err(anyhow::anyhow!("path 不能为空"));
  }
  if is_dir {
    sftp.rmdir(Path::new(path))?;
    Ok(())
  } else {
    sftp.unlink(Path::new(path))?;
    Ok(())
  }
}

fn download_file(
  app: &tauri::AppHandle,
  session_id: &str,
  sftp: &ssh2::Sftp,
  remote_path: &str,
  local_path: &str,
) -> Result<(), anyhow::Error> {
  let remote_path = remote_path.trim();
  let local_path = local_path.trim();
  let mut transferred: u64 = 0;
  let total = (!remote_path.is_empty())
    .then(|| sftp.stat(Path::new(remote_path)).ok().and_then(|s| s.size))
    .flatten();

  emit_sftp_progress(
    app,
    SftpProgressPayload {
      session_id: session_id.to_string(),
      direction: SftpDirection::Download,
      local_path: local_path.to_string(),
      remote_path: remote_path.to_string(),
      transferred,
      total,
      done: false,
      ok: true,
      message: None,
    },
  );

  let result: Result<(), anyhow::Error> = (|| {
    if remote_path.is_empty() {
      return Err(anyhow::anyhow!("remote_path 不能为空"));
    }
    if local_path.is_empty() {
      return Err(anyhow::anyhow!("local_path 不能为空"));
    }

    if let Some(parent) = Path::new(local_path).parent() {
      std::fs::create_dir_all(parent)?;
    }

    let mut remote = sftp.open(Path::new(remote_path))?;
    let mut local = std::fs::File::create(local_path)?;
    let mut buf = [0u8; 64 * 1024];
    let mut last_emit = Instant::now();

    loop {
      let n = remote.read(&mut buf)?;
      if n == 0 {
        break;
      }
      local.write_all(&buf[..n])?;
      transferred = transferred.saturating_add(n as u64);

      let now = Instant::now();
      if now.duration_since(last_emit) >= Duration::from_millis(100) {
        last_emit = now;
        emit_sftp_progress(
          app,
          SftpProgressPayload {
            session_id: session_id.to_string(),
            direction: SftpDirection::Download,
            local_path: local_path.to_string(),
            remote_path: remote_path.to_string(),
            transferred,
            total,
            done: false,
            ok: true,
            message: None,
          },
        );
      }
    }

    let _ = local.flush();
    Ok(())
  })();

  emit_sftp_progress(
    app,
    SftpProgressPayload {
      session_id: session_id.to_string(),
      direction: SftpDirection::Download,
      local_path: local_path.to_string(),
      remote_path: remote_path.to_string(),
      transferred: total.unwrap_or(transferred),
      total,
      done: true,
      ok: result.is_ok(),
      message: result.as_ref().err().map(|e| e.to_string()),
    },
  );

  result
}

fn upload_file(
  app: &tauri::AppHandle,
  session_id: &str,
  sftp: &ssh2::Sftp,
  local_path: &str,
  remote_path: &str,
) -> Result<(), anyhow::Error> {
  let remote_path = remote_path.trim();
  let local_path = local_path.trim();
  let mut transferred: u64 = 0;
  let total = (!local_path.is_empty())
    .then(|| std::fs::metadata(local_path).ok().map(|m| m.len()))
    .flatten();

  emit_sftp_progress(
    app,
    SftpProgressPayload {
      session_id: session_id.to_string(),
      direction: SftpDirection::Upload,
      local_path: local_path.to_string(),
      remote_path: remote_path.to_string(),
      transferred,
      total,
      done: false,
      ok: true,
      message: None,
    },
  );

  let result: Result<(), anyhow::Error> = (|| {
    if remote_path.is_empty() {
      return Err(anyhow::anyhow!("remote_path 不能为空"));
    }
    if local_path.is_empty() {
      return Err(anyhow::anyhow!("local_path 不能为空"));
    }

    let mut local = std::fs::File::open(local_path)?;
    let mut remote = sftp.create(Path::new(remote_path))?;
    let mut buf = [0u8; 64 * 1024];
    let mut last_emit = Instant::now();

    loop {
      let n = local.read(&mut buf)?;
      if n == 0 {
        break;
      }
      remote.write_all(&buf[..n])?;
      transferred = transferred.saturating_add(n as u64);

      let now = Instant::now();
      if now.duration_since(last_emit) >= Duration::from_millis(100) {
        last_emit = now;
        emit_sftp_progress(
          app,
          SftpProgressPayload {
            session_id: session_id.to_string(),
            direction: SftpDirection::Upload,
            local_path: local_path.to_string(),
            remote_path: remote_path.to_string(),
            transferred,
            total,
            done: false,
            ok: true,
            message: None,
          },
        );
      }
    }

    let _ = remote.flush();

    // 上传完成确认：若可获取本地总大小，则校验远端文件大小一致后再算“完成”
    if let Some(expect) = total {
      if let Ok(stat) = sftp.stat(Path::new(remote_path)) {
        if let Some(actual) = stat.size {
          if actual != expect {
            return Err(anyhow::anyhow!("上传校验失败：远端大小 {} 与本地大小 {} 不一致", actual, expect));
          }
        }
      }
    }
    Ok(())
  })();

  emit_sftp_progress(
    app,
    SftpProgressPayload {
      session_id: session_id.to_string(),
      direction: SftpDirection::Upload,
      local_path: local_path.to_string(),
      remote_path: remote_path.to_string(),
      transferred: total.unwrap_or(transferred),
      total,
      done: true,
      ok: result.is_ok(),
      message: result.as_ref().err().map(|e| e.to_string()),
    },
  );

  result
}

fn verify_or_record_host_key(
  app: &tauri::AppHandle,
  sess: &Session,
  session: &SessionInfo,
) -> Result<(), anyhow::Error> {
  let app_data_dir = app
    .path_resolver()
    .app_data_dir()
    .ok_or_else(|| anyhow::anyhow!("无法获取应用数据目录"))?
    .join("my-mobax");
  std::fs::create_dir_all(&app_data_dir)?;

  let known_hosts_path = app_data_dir.join("known_hosts");
  let mut known_hosts = sess.known_hosts()?;
  let _ = known_hosts.read_file(&known_hosts_path, KnownHostFileKind::OpenSSH);

  let (host_key, host_key_type) = sess
    .host_key()
    .ok_or_else(|| anyhow::anyhow!("无法获取主机指纹"))?;

  match known_hosts.check_port(session.host.as_str(), session.port, host_key) {
    CheckResult::Match => Ok(()),
    CheckResult::NotFound => {
      // libssh2 约定：带端口的条目需要写成 "[host]:port"
      let host_port = format!("[{}]:{}", session.host, session.port);
      known_hosts.add(&host_port, host_key, "", host_key_type.into())?;
      known_hosts.write_file(&known_hosts_path, KnownHostFileKind::OpenSSH)?;
      Ok(())
    }
    CheckResult::Mismatch => Err(anyhow::anyhow!("主机指纹不匹配（可能存在中间人攻击）")),
    CheckResult::Failure => Err(anyhow::anyhow!("主机指纹校验失败")),
  }
}
