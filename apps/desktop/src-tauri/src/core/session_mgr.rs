use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crossbeam_channel::{bounded, Sender};
use tauri::AppHandle;

use crate::core::events::{emit_status, TerminalStatus};
use crate::core::model::{Protocol, SessionInfo};
use crate::core::transport::ssh::{spawn_ssh_worker, RemoteFileEntry, WorkerCommand};

#[derive(Clone)]
pub struct SessionManager {
  app: AppHandle,
  inner: Arc<Mutex<HashMap<String, Sender<WorkerCommand>>>>,
}

impl SessionManager {
  pub fn new(app: AppHandle) -> Self {
    Self {
      app,
      inner: Arc::new(Mutex::new(HashMap::new())),
    }
  }

  pub fn app_handle(&self) -> &AppHandle {
    &self.app
  }

  pub fn connect(
    &self,
    session: SessionInfo,
    cols: u16,
    rows: u16,
    password_fetcher: impl FnOnce() -> Option<String>,
  ) -> Result<(), anyhow::Error> {
    let mut map = self.inner.lock().expect("session map poisoned");

    if let Some(tx) = map.get(&session.id).cloned() {
      // 通过 Ping 探测 worker 是否仍然存活；若接收端已断开，说明需要重新连接。
      if tx.send(WorkerCommand::Ping).is_err() {
        map.remove(&session.id);
      } else {
        // 复用现有连接/连接中状态。
        return Ok(());
      }
    }

    match session.protocol {
      Protocol::Ssh => {
        emit_status(
          &self.app,
          &session.id,
          TerminalStatus::Connecting,
          Some("读取密码中...".to_string()),
        );
        let password = password_fetcher();
        let worker = spawn_ssh_worker(self.app.clone(), session.clone(), password, cols, rows)?;
        map.insert(session.id.clone(), worker.tx);
        Ok(())
      }
      _ => Err(anyhow::anyhow!("该协议暂未实现")),
    }
  }

  pub fn write(&self, session_id: &str, data: String) -> Result<(), anyhow::Error> {
    let tx = {
      let map = self.inner.lock().expect("session map poisoned");
      map
        .get(session_id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("会话未连接"))?
    };

    if tx.send(WorkerCommand::Write(data)).is_err() {
      let mut map = self.inner.lock().expect("session map poisoned");
      map.remove(session_id);
      return Err(anyhow::anyhow!("会话已断开"));
    }
    Ok(())
  }

  pub fn resize(&self, session_id: &str, cols: u16, rows: u16) -> Result<(), anyhow::Error> {
    let tx = {
      let map = self.inner.lock().expect("session map poisoned");
      map
        .get(session_id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("会话未连接"))?
    };

    if tx.send(WorkerCommand::Resize { cols, rows }).is_err() {
      let mut map = self.inner.lock().expect("session map poisoned");
      map.remove(session_id);
      return Err(anyhow::anyhow!("会话已断开"));
    }
    Ok(())
  }

  pub fn disconnect(&self, session_id: &str) -> Result<(), anyhow::Error> {
    let mut map = self.inner.lock().expect("session map poisoned");
    if let Some(tx) = map.remove(session_id) {
      let _ = tx.send(WorkerCommand::Disconnect);
    }
    Ok(())
  }

  pub fn sftp_list_dir(&self, session_id: &str, path: String) -> Result<Vec<RemoteFileEntry>, anyhow::Error> {
    let tx = {
      let map = self.inner.lock().expect("session map poisoned");
      map
        .get(session_id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("会话未连接"))?
    };

    let (resp_tx, resp_rx) = bounded::<Result<Vec<RemoteFileEntry>, String>>(1);
    if tx
      .send(WorkerCommand::SftpList {
        path,
        resp: resp_tx,
      })
      .is_err()
    {
      let mut map = self.inner.lock().expect("session map poisoned");
      map.remove(session_id);
      return Err(anyhow::anyhow!("会话已断开"));
    }

    match resp_rx.recv_timeout(Duration::from_secs(20)) {
      Ok(result) => result.map_err(anyhow::Error::msg),
      Err(_) => Err(anyhow::anyhow!("SFTP 列表请求超时")),
    }
  }

  pub fn sftp_realpath(&self, session_id: &str, path: String) -> Result<String, anyhow::Error> {
    let tx = {
      let map = self.inner.lock().expect("session map poisoned");
      map
        .get(session_id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("会话未连接"))?
    };

    let (resp_tx, resp_rx) = bounded::<Result<String, String>>(1);
    if tx
      .send(WorkerCommand::SftpRealpath {
        path,
        resp: resp_tx,
      })
      .is_err()
    {
      let mut map = self.inner.lock().expect("session map poisoned");
      map.remove(session_id);
      return Err(anyhow::anyhow!("会话已断开"));
    }

    match resp_rx.recv_timeout(Duration::from_secs(10)) {
      Ok(result) => result.map_err(anyhow::Error::msg),
      Err(_) => Err(anyhow::anyhow!("SFTP realpath 请求超时")),
    }
  }

  pub fn sftp_download(&self, session_id: &str, remote_path: String, local_path: String) -> Result<(), anyhow::Error> {
    let tx = {
      let map = self.inner.lock().expect("session map poisoned");
      map
        .get(session_id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("会话未连接"))?
    };

    let (resp_tx, resp_rx) = bounded::<Result<(), String>>(1);
    if tx
      .send(WorkerCommand::SftpDownload {
        remote_path,
        local_path,
        resp: resp_tx,
      })
      .is_err()
    {
      let mut map = self.inner.lock().expect("session map poisoned");
      map.remove(session_id);
      return Err(anyhow::anyhow!("会话已断开"));
    }

    match resp_rx.recv_timeout(Duration::from_secs(300)) {
      Ok(result) => result.map_err(anyhow::Error::msg),
      Err(_) => Err(anyhow::anyhow!("SFTP 下载请求超时")),
    }
  }

  pub fn sftp_delete(&self, session_id: &str, path: String, is_dir: bool) -> Result<(), anyhow::Error> {
    let tx = {
      let map = self.inner.lock().expect("session map poisoned");
      map
        .get(session_id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("会话未连接"))?
    };

    let (resp_tx, resp_rx) = bounded::<Result<(), String>>(1);
    if tx
      .send(WorkerCommand::SftpDelete {
        path,
        is_dir,
        resp: resp_tx,
      })
      .is_err()
    {
      let mut map = self.inner.lock().expect("session map poisoned");
      map.remove(session_id);
      return Err(anyhow::anyhow!("会话已断开"));
    }

    match resp_rx.recv_timeout(Duration::from_secs(20)) {
      Ok(result) => result.map_err(anyhow::Error::msg),
      Err(_) => Err(anyhow::anyhow!("SFTP 删除请求超时")),
    }
  }

  pub fn sftp_upload(&self, session_id: &str, local_path: String, remote_path: String) -> Result<(), anyhow::Error> {
    let tx = {
      let map = self.inner.lock().expect("session map poisoned");
      map
        .get(session_id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("会话未连接"))?
    };

    let (resp_tx, resp_rx) = bounded::<Result<(), String>>(1);
    if tx
      .send(WorkerCommand::SftpUpload {
        local_path,
        remote_path,
        resp: resp_tx,
      })
      .is_err()
    {
      let mut map = self.inner.lock().expect("session map poisoned");
      map.remove(session_id);
      return Err(anyhow::anyhow!("会话已断开"));
    }

    match resp_rx.recv_timeout(Duration::from_secs(300)) {
      Ok(result) => result.map_err(anyhow::Error::msg),
      Err(_) => Err(anyhow::anyhow!("SFTP 上传请求超时")),
    }
  }
}
