use std::fs::OpenOptions;
use std::path::PathBuf;

use simplelog::{Config, LevelFilter, WriteLogger};
use tauri::AppHandle;

pub fn init_logger(app: &AppHandle) -> Result<(), anyhow::Error> {
  // 优先把日志写到“仓库根目录的 debug.log”，方便你直接在项目根目录查看
  // 如果无法定位或无权限写入，再回退到系统日志目录。
  let log_path = match try_find_repo_root() {
    Some(root) => root.join("debug.log"),
    None => {
      let dir = app
        .path_resolver()
        .app_log_dir()
        .ok_or_else(|| anyhow::anyhow!("无法获取日志目录"))?;
      std::fs::create_dir_all(&dir)?;
      dir.join("my-mobax.log")
    }
  };

  let file = OpenOptions::new()
    .create(true)
    .append(true)
    .open(&log_path)?;

  // Info 级别可以避免底层库（例如 sled）的 Debug 输出刷屏
  WriteLogger::init(LevelFilter::Info, Config::default(), file)?;
  log::info!("日志已初始化: {}", log_path.display());
  Ok(())
}

fn try_find_repo_root() -> Option<PathBuf> {
  let mut dir = std::env::current_dir().ok()?;
  for _ in 0..12 {
    // 以当前仓库结构为锚点：根目录下存在 apps/ 与 .gitignore
    if dir.join("apps").is_dir() && dir.join(".gitignore").is_file() {
      return Some(dir);
    }
    if !dir.pop() {
      break;
    }
  }
  None
}
