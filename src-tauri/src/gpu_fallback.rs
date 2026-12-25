//! Windows WebView2 GPU 崩溃兜底与启动参数合并模块。
//!
//! 背景：部分显卡驱动 + 虚拟显示器组合（如 RX 7900 XT + GameViewer 虚拟显示器）
//! 会让 Chromium GPU 进程连续启动失败（Crashpad dump: `0x80000003` /
//! `GPU process isn't usable. Goodbye.`），导致浏览器进程退出、只剩 Tauri 白屏空壳。
//!
//! 本模块提供：
//! 1. **启动参数显式合并**：保留 wry 默认参数（`--disable-features=msWebOOUI,...` 与
//!    `--autoplay-policy=no-user-gesture-required`），并把 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`、
//!    应用 CLI 标志及兼容渲染模式参数合并到 `additional_browser_args` 中；
//! 2. **三级渲染模式**：`Hardware` → `DisableGpu` → `SwiftShader`；
//! 3. **Crashpad 崩溃检测与自动降级**：启动期写入 `startup-probe.txt`，前端挂载调用
//!    `app_ready` 后清除；若启动期 `EBWebView\Crashpad\reports` 新增 `.dmp` 文件，
//!    自动将 `render-mode.txt` 升级到下一兼容档位，并弹窗引导一键重启。

#![cfg_attr(not(target_os = "windows"), allow(dead_code))]

#[cfg(target_os = "windows")]
use std::fs;
use std::path::Path;
#[cfg(target_os = "windows")]
use std::path::PathBuf;
#[cfg(target_os = "windows")]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(target_os = "windows")]
use std::sync::Arc;
#[cfg(target_os = "windows")]
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 与 wry-0.58.2 默认行为一致的基础 WebView2 启动参数。
pub const DEFAULT_WEBVIEW2_ARGS: &str =
  "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

#[cfg(target_os = "windows")]
pub const RENDER_MODE_FILE: &str = "render-mode.txt";
#[cfg(target_os = "windows")]
pub const STARTUP_PROBE_FILE: &str = "startup-probe.txt";
#[cfg(target_os = "windows")]
pub const RESTART_WAIT_FLAG: &str = "--gpu-restart-wait";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenderMode {
  Hardware,
  DisableGpu,
  SwiftShader,
}

impl RenderMode {
  pub fn as_str(self) -> &'static str {
    match self {
      Self::Hardware => "hardware",
      Self::DisableGpu => "disable-gpu",
      Self::SwiftShader => "swiftshader",
    }
  }

  pub fn display_name(self) -> &'static str {
    match self {
      Self::Hardware => "默认硬件加速",
      Self::DisableGpu => "禁用 GPU 加速模式",
      Self::SwiftShader => "SwiftShader 纯软件渲染模式",
    }
  }

  pub fn escalate(self) -> Option<Self> {
    match self {
      Self::Hardware => Some(Self::DisableGpu),
      Self::DisableGpu => Some(Self::SwiftShader),
      Self::SwiftShader => None,
    }
  }

  pub fn browser_flags(self) -> &'static [&'static str] {
    match self {
      Self::Hardware => &[],
      Self::DisableGpu => &["--disable-gpu", "--disable-gpu-sandbox"],
      Self::SwiftShader => &[
        "--disable-gpu",
        "--disable-gpu-sandbox",
        "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader",
      ],
    }
  }

  fn rank(self) -> u8 {
    match self {
      Self::Hardware => 0,
      Self::DisableGpu => 1,
      Self::SwiftShader => 2,
    }
  }
}

pub fn parse_render_mode(raw: &str) -> Option<RenderMode> {
  match raw.trim().to_ascii_lowercase().as_str() {
    "hardware" | "default" | "gpu" | "auto" => Some(RenderMode::Hardware),
    "disable-gpu" | "disable_gpu" | "safe" | "safe-gpu" | "no-gpu" => Some(RenderMode::DisableGpu),
    "swiftshader" | "software" | "software-render" | "cpu" => Some(RenderMode::SwiftShader),
    _ => None,
  }
}

/// 按引号感知切分浏览器启动参数，避免带空格的参数值被拆坏。
pub fn split_browser_args(input: &str) -> Vec<String> {
  let mut tokens = Vec::new();
  let mut cur = String::new();
  let mut in_quotes = false;
  let mut has_token = false;

  for ch in input.chars() {
    match ch {
      '"' => {
        in_quotes = !in_quotes;
        cur.push(ch);
        has_token = true;
      }
      c if c.is_whitespace() && !in_quotes => {
        if has_token {
          tokens.push(std::mem::take(&mut cur));
          has_token = false;
        }
      }
      c => {
        cur.push(c);
        has_token = true;
      }
    }
  }
  if has_token {
    tokens.push(cur);
  }
  tokens
}

fn push_disable_features(features: &mut Vec<String>, raw_value: &str) {
  for item in raw_value.split(',') {
    let trimmed = item.trim();
    if !trimmed.is_empty() && !features.iter().any(|f| f == trimmed) {
      features.push(trimmed.to_string());
    }
  }
}

fn push_unique_token(out: &mut Vec<String>, token: &str) {
  if !out.iter().any(|existing| existing == token) {
    out.push(token.to_string());
  }
}

/// 合并 wry 默认参数、当前渲染模式参数以及用户 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`。
pub fn merge_browser_args(base: &str, mode: RenderMode, env_extra: Option<&str>) -> String {
  let mut disable_features: Vec<String> = Vec::new();
  let mut others: Vec<String> = Vec::new();

  let ingest = |raw: &str, features: &mut Vec<String>, rest: &mut Vec<String>| {
    for tok in split_browser_args(raw) {
      if let Some(val) = tok.strip_prefix("--disable-features=") {
        push_disable_features(features, val);
      } else {
        push_unique_token(rest, &tok);
      }
    }
  };

  ingest(base, &mut disable_features, &mut others);
  if let Some(extra) = env_extra {
    ingest(extra, &mut disable_features, &mut others);
  }

  for flag in mode.browser_flags() {
    if let Some((key, _)) = flag.split_once('=') {
      // SwiftShader 强制指定 ANGLE 后端，避免残留的冲突参数（如旧的 --use-angle=d3d11）。
      if mode == RenderMode::SwiftShader && key == "--use-angle" {
        others.retain(|t| !t.starts_with("--use-angle="));
      } else if others.iter().any(|t| t.starts_with(&format!("{key}="))) {
        continue;
      }
    }
    push_unique_token(&mut others, flag);
  }

  let mut final_tokens = Vec::new();
  if !disable_features.is_empty() {
    final_tokens.push(format!("--disable-features={}", disable_features.join(",")));
  }
  final_tokens.extend(others);
  final_tokens.join(" ")
}

fn is_truthy(raw: Option<&str>) -> bool {
  matches!(
    raw.map(|s| s.trim().to_ascii_lowercase()).as_deref(),
    Some("1" | "true" | "yes" | "on")
  )
}

#[derive(Debug, PartialEq, Eq)]
pub struct ResolvedMode {
  pub mode: RenderMode,
  pub reset_persisted: bool,
  pub explicit_override: bool,
}

/// 优先级：CLI 显式参数 > 环境变量 > 持久化文件 > 默认 Hardware。
pub fn resolve_render_mode(
  cli_args: &[String],
  env_mode: Option<&str>,
  env_safe: Option<&str>,
  env_disable: Option<&str>,
  persisted: Option<RenderMode>,
) -> ResolvedMode {
  let mut cli_mode: Option<RenderMode> = None;
  let mut reset_persisted = false;

  for arg in cli_args {
    match arg.as_str() {
      "--reset-gpu-mode" | "--hardware-gpu" => {
        cli_mode = Some(RenderMode::Hardware);
        reset_persisted = true;
      }
      "--disable-gpu" | "--safe-gpu" => {
        cli_mode = Some(RenderMode::DisableGpu);
        reset_persisted = false;
      }
      "--software-render" | "--swiftshader" => {
        cli_mode = Some(RenderMode::SwiftShader);
        reset_persisted = false;
      }
      _ => {}
    }
  }

  if let Some(mode) = cli_mode {
    return ResolvedMode {
      mode,
      reset_persisted,
      explicit_override: true,
    };
  }

  if let Some(raw) = env_mode
    && let Some(mode) = parse_render_mode(raw)
  {
    return ResolvedMode {
      mode,
      reset_persisted: false,
      explicit_override: true,
    };
  }

  if is_truthy(env_safe) || is_truthy(env_disable) {
    return ResolvedMode {
      mode: RenderMode::DisableGpu,
      reset_persisted: false,
      explicit_override: true,
    };
  }

  ResolvedMode {
    mode: persisted.unwrap_or(RenderMode::Hardware),
    reset_persisted: false,
    explicit_override: false,
  }
}

pub fn format_probe(ts: u64, crashpad_count: usize, mode: RenderMode) -> String {
  format!("{ts}\n{crashpad_count}\n{}\n", mode.as_str())
}

pub fn parse_probe(raw: &str) -> Option<(u64, usize, RenderMode)> {
  let mut lines = raw.lines();
  let ts = lines.next()?.trim().parse::<u64>().ok()?;
  let count = lines.next()?.trim().parse::<usize>().ok()?;
  let mode = lines.next().and_then(parse_render_mode).unwrap_or(RenderMode::Hardware);
  Some((ts, count, mode))
}

#[derive(Debug, PartialEq, Eq)]
pub enum RecoveryDecision {
  Escalate(RenderMode),
  Exhausted,
}

/// 根据上次未正常完成启动的 probe 与当前 Crashpad `.dmp` 数量判定是否需要降级。
pub fn decide_startup_recovery(
  probe: Option<(u64, usize, RenderMode)>,
  current_dmp_count: usize,
  persisted: Option<RenderMode>,
) -> Option<RecoveryDecision> {
  let (_ts, prev_count, probe_mode) = probe?;
  if current_dmp_count <= prev_count {
    return None;
  }
  let base_mode = match persisted {
    Some(p) if p.rank() > probe_mode.rank() => p,
    _ => probe_mode,
  };
  match base_mode.escalate() {
    Some(next) => Some(RecoveryDecision::Escalate(next)),
    None => Some(RecoveryDecision::Exhausted),
  }
}

/// 统计 Crashpad reports 目录下的 `.dmp` 文件数（大小写不敏感）。
pub fn count_dmp_files(dir: &Path) -> usize {
  let Ok(entries) = std::fs::read_dir(dir) else {
    return 0;
  };
  entries
    .flatten()
    .filter(|entry| {
      let path = entry.path();
      path.is_file()
        && path
          .extension()
          .and_then(|e| e.to_str())
          .is_some_and(|e| e.eq_ignore_ascii_case("dmp"))
    })
    .count()
}

#[cfg(target_os = "windows")]
pub struct StartupPlan {
  pub mode: RenderMode,
  pub additional_browser_args: String,
  pub baseline_dmp_count: usize,
  pub crashpad_dir: PathBuf,
  pub data_dir: PathBuf,
  pub already_exhausted: bool,
}

#[cfg(target_os = "windows")]
pub fn maybe_wait_for_restart() {
  if std::env::args().any(|a| a == RESTART_WAIT_FLAG) {
    std::thread::sleep(Duration::from_millis(450));
  }
}

#[cfg(target_os = "windows")]
fn read_persisted_mode(data_dir: &Path) -> Option<RenderMode> {
  let raw = fs::read_to_string(data_dir.join(RENDER_MODE_FILE)).ok()?;
  parse_render_mode(&raw)
}

#[cfg(target_os = "windows")]
fn write_persisted_mode(data_dir: &Path, mode: RenderMode) {
  let _ = fs::create_dir_all(data_dir);
  let path = data_dir.join(RENDER_MODE_FILE);
  if mode == RenderMode::Hardware {
    let _ = fs::remove_file(path);
  } else {
    let _ = fs::write(path, mode.as_str());
  }
}

#[cfg(target_os = "windows")]
fn now_unix_secs() -> u64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map(|d| d.as_secs())
    .unwrap_or(0)
}

#[cfg(target_os = "windows")]
pub fn prepare_startup(app_local_data_dir: &Path) -> StartupPlan {
  let _ = fs::create_dir_all(app_local_data_dir);
  let crashpad_dir = app_local_data_dir.join("EBWebView").join("Crashpad").join("reports");
  let current_dmp_count = count_dmp_files(&crashpad_dir);
  let cli_args: Vec<String> = std::env::args().skip(1).collect();

  let persisted = read_persisted_mode(app_local_data_dir);
  let env_mode = std::env::var("STARLORE_RENDER_MODE").ok();
  let env_safe = std::env::var("STARLORE_SAFE_GPU").ok();
  let env_disable = std::env::var("STARLORE_DISABLE_GPU").ok();
  let env_wv2_args = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").ok();

  let resolved = resolve_render_mode(
    &cli_args,
    env_mode.as_deref(),
    env_safe.as_deref(),
    env_disable.as_deref(),
    persisted,
  );

  let mut active_mode = resolved.mode;
  let mut already_exhausted = false;

  if resolved.reset_persisted {
    write_persisted_mode(app_local_data_dir, RenderMode::Hardware);
    let _ = fs::remove_file(app_local_data_dir.join(STARTUP_PROBE_FILE));
  } else if !resolved.explicit_override {
    let probe = fs::read_to_string(app_local_data_dir.join(STARTUP_PROBE_FILE))
      .ok()
      .and_then(|s| parse_probe(&s));
    if let Some(decision) = decide_startup_recovery(probe, current_dmp_count, persisted) {
      match decision {
        RecoveryDecision::Escalate(next) => {
          active_mode = next;
          write_persisted_mode(app_local_data_dir, next);
          eprintln!(
            "[starlore] Detected previous WebView2 crash dump; escalating render mode to {}",
            next.as_str()
          );
        }
        RecoveryDecision::Exhausted => {
          already_exhausted = true;
          eprintln!(
            "[starlore] WebView2 crashed even in SwiftShader mode (crashpad dir: {})",
            crashpad_dir.display()
          );
        }
      }
    }
  }

  let additional_browser_args =
    merge_browser_args(DEFAULT_WEBVIEW2_ARGS, active_mode, env_wv2_args.as_deref());

  // 写入启动探针；前端 React 挂载后调用 `app_ready` 会删除它。
  let probe_text = format_probe(now_unix_secs(), current_dmp_count, active_mode);
  let _ = fs::write(app_local_data_dir.join(STARTUP_PROBE_FILE), probe_text);

  StartupPlan {
    mode: active_mode,
    additional_browser_args,
    baseline_dmp_count: current_dmp_count,
    crashpad_dir,
    data_dir: app_local_data_dir.to_path_buf(),
    already_exhausted,
  }
}

#[cfg(target_os = "windows")]
pub fn mark_app_ready(app_local_data_dir: &Path, app_ready: &AtomicBool) {
  app_ready.store(true, Ordering::Release);
  let _ = fs::remove_file(app_local_data_dir.join(STARTUP_PROBE_FILE));
}

#[cfg(target_os = "windows")]
fn show_message_box(title: &str, body: &str, flags: u32) -> i32 {
  let title_w: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
  let body_w: Vec<u16> = body.encode_utf16().chain(std::iter::once(0)).collect();
  unsafe {
    use windows_sys::Win32::UI::WindowsAndMessaging::MessageBoxW;
    MessageBoxW(std::ptr::null_mut(), body_w.as_ptr(), title_w.as_ptr(), flags)
  }
}

#[cfg(target_os = "windows")]
fn restart_current_exe() {
  let Ok(exe) = std::env::current_exe() else {
    return;
  };
  let mut cmd = std::process::Command::new(exe);
  for arg in std::env::args_os().skip(1) {
    let s = arg.to_string_lossy();
    // 重启时去掉显式重置或冲突 GPU 标志，让持久化 render-mode.txt 生效。
    if matches!(
      s.as_ref(),
      "--reset-gpu-mode"
        | "--hardware-gpu"
        | "--disable-gpu"
        | "--safe-gpu"
        | "--software-render"
        | "--swiftshader"
        | RESTART_WAIT_FLAG
    ) {
      continue;
    }
    cmd.arg(arg);
  }
  cmd.arg(RESTART_WAIT_FLAG);
  if cmd.spawn().is_ok() {
    std::process::exit(0);
  }
}

#[cfg(target_os = "windows")]
pub fn spawn_crash_watcher(plan: StartupPlan, app_ready: Arc<AtomicBool>) {
  use windows_sys::Win32::UI::WindowsAndMessaging::{
    IDYES, MB_ICONERROR, MB_ICONWARNING, MB_OK, MB_YESNO,
  };

  if plan.already_exhausted {
    let crashpad_display = plan.crashpad_dir.display().to_string();
    std::thread::spawn(move || {
      let msg = format!(
        "星语剧场检测到渲染组件（WebView2 GPU 进程）即使在 SwiftShader 纯软件渲染模式下仍异常崩溃。\n\n常见原因：\n1. WebView2 Runtime 版本过旧或组件损坏；\n2. 显卡驱动或虚拟显示器软件（如 GameViewer）与 WebView2 冲突。\n\n建议操作：\n- 更新或修复「Microsoft Edge WebView2 Runtime」；\n- 临时关闭虚拟显示器后重试，或先使用官方 Web 静态包。\n- 如需恢复默认模式，可带参数 --reset-gpu-mode 启动。\n\n崩溃报告目录：{crashpad_display}"
      );
      show_message_box("星语剧场渲染异常", &msg, MB_OK | MB_ICONERROR);
    });
    return;
  }

  std::thread::spawn(move || {
    // 最多观察启动后前 30 秒，一旦前端调用 app_ready 立即退出线程。
    for _ in 0..60 {
      if app_ready.load(Ordering::Acquire) {
        return;
      }
      if count_dmp_files(&plan.crashpad_dir) > plan.baseline_dmp_count {
        // 略作等待确保 Fatal Dump 落盘且避免误报已正常挂载的情况。
        std::thread::sleep(Duration::from_millis(300));
        if app_ready.load(Ordering::Acquire) {
          return;
        }
        if let Some(next_mode) = plan.mode.escalate() {
          write_persisted_mode(&plan.data_dir, next_mode);
          let msg = format!(
            "检测到 WebView2 渲染子进程异常退出（可能导致白屏，常见于部分显卡驱动或虚拟显示器冲突）。\n\n已自动将下次启动切换为「{}」。\n是否立即重启星语剧场？",
            next_mode.display_name()
          );
          let choice = show_message_box("星语剧场渲染兼容提示", &msg, MB_YESNO | MB_ICONWARNING);
          if choice == IDYES {
            restart_current_exe();
          }
        } else {
          let msg = format!(
            "检测到 WebView2 渲染子进程在「{}」下仍异常退出。\n\n建议更新或修复 Microsoft Edge WebView2 Runtime，或排查显卡驱动 / 虚拟显示器冲突。\n\n崩溃报告目录：{}",
            plan.mode.display_name(),
            plan.crashpad_dir.display()
          );
          show_message_box("星语剧场渲染异常", &msg, MB_OK | MB_ICONERROR);
        }
        return;
      }
      std::thread::sleep(Duration::from_millis(500));
    }
  });
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn merge_preserves_defaults_and_env_args() {
    let merged = merge_browser_args(
      DEFAULT_WEBVIEW2_ARGS,
      RenderMode::Hardware,
      Some("--remote-debugging-port=9235 --disable-features=CustomFeature,msWebOOUI"),
    );
    assert!(merged.contains("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CustomFeature"));
    assert!(merged.contains("--autoplay-policy=no-user-gesture-required"));
    assert!(merged.contains("--remote-debugging-port=9235"));
    assert_eq!(merged.matches("--disable-features=").count(), 1);
  }

  #[test]
  fn merge_disable_gpu_deduplicates_flags() {
    let merged = merge_browser_args(
      DEFAULT_WEBVIEW2_ARGS,
      RenderMode::DisableGpu,
      Some("--disable-gpu"),
    );
    assert_eq!(merged.matches("--disable-gpu ").count() + usize::from(merged.ends_with("--disable-gpu")), 1);
    assert!(merged.contains("--disable-gpu-sandbox"));
  }

  #[test]
  fn merge_swiftshader_replaces_conflicting_angle() {
    let merged = merge_browser_args(
      DEFAULT_WEBVIEW2_ARGS,
      RenderMode::SwiftShader,
      Some("--use-angle=d3d11"),
    );
    assert!(!merged.contains("--use-angle=d3d11"));
    assert!(merged.contains("--use-angle=swiftshader"));
    assert!(merged.contains("--enable-unsafe-swiftshader"));
    assert!(merged.contains("--disable-gpu"));
    assert!(merged.contains("--disable-gpu-sandbox"));
  }

  #[test]
  fn split_browser_args_respects_quotes() {
    let parts = split_browser_args(r#"--user-agent="My Agent/1.0" --disable-gpu"#);
    assert_eq!(parts, vec![r#"--user-agent="My Agent/1.0""#, "--disable-gpu"]);
  }

  #[test]
  fn resolve_render_mode_precedence() {
    let cli_reset = vec!["--reset-gpu-mode".to_string()];
    let r = resolve_render_mode(&cli_reset, Some("swiftshader"), Some("1"), None, Some(RenderMode::DisableGpu));
    assert_eq!(r.mode, RenderMode::Hardware);
    assert!(r.reset_persisted);

    let cli_sw = vec!["--software-render".to_string()];
    let r = resolve_render_mode(&cli_sw, Some("hardware"), None, None, Some(RenderMode::Hardware));
    assert_eq!(r.mode, RenderMode::SwiftShader);
    assert!(r.explicit_override);

    let r = resolve_render_mode(&[], Some("disable-gpu"), None, None, Some(RenderMode::Hardware));
    assert_eq!(r.mode, RenderMode::DisableGpu);
    assert!(r.explicit_override);

    let r = resolve_render_mode(&[], None, Some("1"), None, Some(RenderMode::Hardware));
    assert_eq!(r.mode, RenderMode::DisableGpu);
    assert!(r.explicit_override);

    let r = resolve_render_mode(&[], None, None, None, Some(RenderMode::SwiftShader));
    assert_eq!(r.mode, RenderMode::SwiftShader);
    assert!(!r.explicit_override);

    let r = resolve_render_mode(&[], None, None, None, None);
    assert_eq!(r.mode, RenderMode::Hardware);
    assert!(!r.explicit_override);
  }

  #[test]
  fn startup_recovery_escalates_on_new_crashpad_dump() {
    let probe = Some((1000, 2, RenderMode::Hardware));
    assert_eq!(decide_startup_recovery(probe, 2, None), None);
    assert_eq!(
      decide_startup_recovery(probe, 3, None),
      Some(RecoveryDecision::Escalate(RenderMode::DisableGpu))
    );
    assert_eq!(
      decide_startup_recovery(Some((1000, 3, RenderMode::DisableGpu)), 4, None),
      Some(RecoveryDecision::Escalate(RenderMode::SwiftShader))
    );
    assert_eq!(
      decide_startup_recovery(Some((1000, 4, RenderMode::SwiftShader)), 5, None),
      Some(RecoveryDecision::Exhausted)
    );
  }

  #[test]
  fn probe_round_trip() {
    let text = format_probe(1700000000, 7, RenderMode::DisableGpu);
    assert_eq!(parse_probe(&text), Some((1700000000, 7, RenderMode::DisableGpu)));
  }

  #[test]
  fn count_dmp_files_only_counts_dmp_case_insensitive() {
    let tmp = std::env::temp_dir().join(format!("starlore-gpu-fallback-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();
    std::fs::write(tmp.join("a.dmp"), b"1").unwrap();
    std::fs::write(tmp.join("b.DMP"), b"2").unwrap();
    std::fs::write(tmp.join("metadata"), b"3").unwrap();
    assert_eq!(count_dmp_files(&tmp), 2);
    let _ = std::fs::remove_dir_all(&tmp);
  }
}
