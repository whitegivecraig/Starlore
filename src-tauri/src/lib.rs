mod gpu_fallback;
mod memory_db;
mod net_proxy;
mod stage_assets;

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(target_os = "windows")]
use std::sync::atomic::AtomicBool;
#[cfg(target_os = "windows")]
use std::sync::Arc;
use tauri::Manager;

#[cfg(target_os = "windows")]
struct AppReadyFlag(Arc<AtomicBool>);

#[tauri::command]
fn app_ready(app: tauri::AppHandle) {
  #[cfg(target_os = "windows")]
  if let (Ok(local_dir), Some(flag)) = (
    app.path().app_local_data_dir(),
    app.try_state::<AppReadyFlag>(),
  ) {
    gpu_fallback::mark_app_ready(&local_dir, &flag.0);
  }
  #[cfg(not(target_os = "windows"))]
  let _ = app;
}

#[derive(Serialize, Deserialize)]
struct VaultSnapshot {
  ts: u64,
  json: String,
  path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultInfo {
  path: String,
  exists: bool,
  ts: Option<u64>,
  size_bytes: u64,
  session_count: usize,
}

fn vault_dir_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("vault");
  fs::create_dir_all(dir.join("sessions")).map_err(|e| e.to_string())?;
  Ok(dir)
}

fn legacy_vault_file_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  Ok(dir.join("starlore-vault.json"))
}

pub(crate) fn sanitize_id(id: &str) -> Result<String, String> {
  let clean: String = id
    .chars()
    .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
    .collect();
  if clean.is_empty() {
    return Err("invalid shard id".to_string());
  }
  Ok(clean)
}

// 本地舞台模型导入命令（实现在 stage_assets 模块，包一层保证 Tauri 命令宏在同一模块展开）。
#[tauri::command]
fn pick_stage_model_source(kind: String) -> Result<Option<stage_assets::PickedStageSource>, String> {
  stage_assets::pick_stage_model_source_impl(kind)
}

#[tauri::command]
async fn import_stage_model(
  app: tauri::AppHandle,
  role_id: String,
  source: stage_assets::PickedStageSource,
) -> Result<stage_assets::StageModelAsset, String> {
  stage_assets::import_stage_model_impl(app, role_id, source).await
}

#[tauri::command]
async fn delete_stage_model(app: tauri::AppHandle, role_id: String) -> Result<(), String> {
  stage_assets::delete_stage_model_impl(app, role_id).await
}

fn shard_path(vault_dir: &Path, shard_type: &str, shard_id: Option<&str>) -> Result<PathBuf, String> {
  match shard_type {
    "meta" | "characters" | "worldbooks" | "personas" | "summaries" => {
      Ok(vault_dir.join(format!("{shard_type}.json")))
    }
    "session" => {
      let sid = sanitize_id(shard_id.ok_or_else(|| "missing session id".to_string())?)?;
      Ok(vault_dir.join("sessions").join(format!("{sid}.json")))
    }
    _ => Err(format!("unknown shard type: {shard_type}")),
  }
}

fn atomic_write(target: &Path, content: &str) -> Result<(), String> {
  if let Some(parent) = target.parent() {
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
  }
  let tmp = target.with_extension("tmp");
  fs::write(&tmp, content).map_err(|e| e.to_string())?;
  fs::rename(&tmp, target).map_err(|e| e.to_string())?;
  Ok(())
}

fn dir_size_and_sessions(vault_dir: &Path) -> (u64, usize) {
  let mut total = 0u64;
  let mut session_count = 0usize;
  if let Ok(entries) = fs::read_dir(vault_dir) {
    for entry in entries.flatten() {
      let path = entry.path();
      if path.is_file()
        && let Ok(meta) = entry.metadata()
      {
        total += meta.len();
      }
    }
  }
  if let Ok(entries) = fs::read_dir(vault_dir.join("sessions")) {
    for entry in entries.flatten() {
      let path = entry.path();
      if path.is_file() && path.extension().and_then(|e| e.to_str()) == Some("json") {
        session_count += 1;
        if let Ok(meta) = entry.metadata() {
          total += meta.len();
        }
      }
    }
  }
  (total, session_count)
}

#[tauri::command]
async fn vault_write_shard(
  app: tauri::AppHandle,
  shard_type: String,
  shard_id: Option<String>,
  json: String,
) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    let dir = vault_dir_path(&app)?;
    let target = shard_path(&dir, &shard_type, shard_id.as_deref())?;
    atomic_write(&target, &json)
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn vault_read_shard(
  app: tauri::AppHandle,
  shard_type: String,
  shard_id: Option<String>,
) -> Result<Option<String>, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let dir = vault_dir_path(&app)?;
    let target = shard_path(&dir, &shard_type, shard_id.as_deref())?;
    if !target.exists() {
      return Ok(None);
    }
    let raw = fs::read_to_string(&target).map_err(|e| e.to_string())?;
    Ok(Some(raw))
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn vault_delete_shard(
  app: tauri::AppHandle,
  shard_type: String,
  shard_id: Option<String>,
) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    let dir = vault_dir_path(&app)?;
    let target = shard_path(&dir, &shard_type, shard_id.as_deref())?;
    if target.exists() {
      fs::remove_file(&target).map_err(|e| e.to_string())?;
    }
    Ok(())
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn vault_list_sessions(app: tauri::AppHandle) -> Result<Vec<String>, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let dir = vault_dir_path(&app)?.join("sessions");
    let mut ids = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
      for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file()
          && path.extension().and_then(|e| e.to_str()) == Some("json")
          && let Some(stem) = path.file_stem().and_then(|s| s.to_str())
        {
          ids.push(stem.to_string());
        }
      }
    }
    Ok(ids)
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_vault_snapshot(app: tauri::AppHandle) -> Result<Option<VaultSnapshot>, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let path = legacy_vault_file_path(&app)?;
    let target = if path.exists() {
      path.clone()
    } else {
      let backup = path.with_file_name("starlore-vault.prev.json");
      if backup.exists() {
        backup
      } else {
        return Ok(None);
      }
    };
    let raw = fs::read_to_string(&target).map_err(|e| e.to_string())?;
    let mut parsed: VaultSnapshot = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    parsed.path = target.to_string_lossy().to_string();
    Ok(Some(parsed))
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_vault_info(app: tauri::AppHandle) -> Result<VaultInfo, String> {
  tauri::async_runtime::spawn_blocking(move || {
    let dir = vault_dir_path(&app)?;
    let meta_path = dir.join("meta.json");
    if meta_path.exists() {
      let ts = fs::read_to_string(&meta_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|v| v.get("ts").and_then(|t| t.as_u64()));
      let (size_bytes, session_count) = dir_size_and_sessions(&dir);
      return Ok(VaultInfo {
        path: dir.to_string_lossy().to_string(),
        exists: true,
        ts,
        size_bytes,
        session_count,
      });
    }

    // 兼容检查旧版单文件保险库
    let legacy = legacy_vault_file_path(&app)?;
    if legacy.exists() {
      let meta = fs::metadata(&legacy).map_err(|e| e.to_string())?;
      let ts = fs::File::open(&legacy).ok().and_then(|mut f| {
        use std::io::Read;
        let mut buf = [0u8; 256];
        let n = f.read(&mut buf).ok()?;
        let head = String::from_utf8_lossy(&buf[..n]);
        let idx = head.find("\"ts\":")?;
        let rest = head[idx + 5..].trim_start();
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        digits.parse::<u64>().ok()
      });
      return Ok(VaultInfo {
        path: legacy.to_string_lossy().to_string(),
        exists: true,
        ts,
        size_bytes: meta.len(),
        session_count: 0,
      });
    }

    Ok(VaultInfo {
      path: dir.to_string_lossy().to_string(),
      exists: false,
      ts: None,
      size_bytes: 0,
      session_count: 0,
    })
  })
  .await
  .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  #[cfg(target_os = "windows")]
  gpu_fallback::maybe_wait_for_restart();

  let builder = tauri::Builder::default();

  #[cfg(desktop)]
  let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
    // 第二次启动不再创建 WebView；恢复并聚焦已有主窗口，规避 WebView2 多实例初始化崩溃。
    if let Some(window) = app.get_webview_window("main") {
      let _ = window.unminimize();
      let _ = window.show();
      let _ = window.set_focus();
    }
  }));

  let app = builder
    .invoke_handler(tauri::generate_handler![
      app_ready,
      vault_write_shard,
      vault_read_shard,
      vault_delete_shard,
      vault_list_sessions,
      read_vault_snapshot,
      get_vault_info,
      pick_stage_model_source,
      import_stage_model,
      delete_stage_model,
      net_proxy::native_http_fetch,
      net_proxy::native_http_stream_start,
      net_proxy::native_http_stream_abort,
      memory_db::memory_index_session,
      memory_db::memory_index_summaries,
      memory_db::memory_search_fts,
      memory_db::memory_put_embeddings,
      memory_db::memory_get_embeddings,
      memory_db::memory_stats
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      if let Some(win_cfg) = app.config().app.windows.first().cloned() {
        let mut win_builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &win_cfg)?;
        #[cfg(target_os = "windows")]
        {
          let local_dir = app.path().app_local_data_dir()?;
          let ready_flag = Arc::new(AtomicBool::new(false));
          app.manage(AppReadyFlag(Arc::clone(&ready_flag)));
          let plan = gpu_fallback::prepare_startup(&local_dir);
          win_builder = win_builder.additional_browser_args(&plan.additional_browser_args);
          win_builder.build()?;
          gpu_fallback::spawn_crash_watcher(plan, ready_flag);
        }
        #[cfg(not(target_os = "windows"))]
        {
          win_builder.build()?;
        }
      }
      Ok(())
    })
    .build(tauri::generate_context!());
  match app {
    Ok(app) => app.run(|_app, _event| {}),
    Err(err) => {
      eprintln!("Starlore failed to initialize webview: {err}");
      #[cfg(target_os = "windows")]
      {
        let title = "星语剧场启动失败\0".encode_utf16().collect::<Vec<_>>();
        let message = format!(
          "无法初始化应用窗口或 WebView2 渲染组件。\n\n请更新 Microsoft Edge WebView2 Runtime，并确认没有残留的 Starlore / WebView2 进程后重试。\n\n技术详情：{err}\0"
        )
        .encode_utf16()
        .collect::<Vec<_>>();
        unsafe {
          use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
          MessageBoxW(
            std::ptr::null_mut(),
            message.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR,
          );
        }
      }
    }
  }
}
