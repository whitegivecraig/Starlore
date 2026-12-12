//! 本地舞台模型资产导入（按角色隔离）。
//!
//! 支持的模型包形态：
//! - ZIP 压缩包：内部含 `*.model3.json`（Live2D）、`*.vrm` / `*.glb` / `*.gltf`（VRM/glTF），
//!   或自定义 2D 网格绑定 `custom-2d-mesh-rig-v1`（入口为声明该 format 的 JSON，附带 `parts/*.png`）；
//! - 单个 Live2D 入口 `*.model3.json`：会连同同级贴图、moc3、动作目录一起复制；
//! - 单个 `*.vrm` / `*.glb` / `*.gltf` 文件（`.gltf` 会连同同级外部贴图/bin 一起复制）；
//! - 单个 RIG 描述 JSON：连同同目录 `parts/` 一起复制；
//! - 整个模型目录（包含上述入口的文件夹，允许再嵌套一层）。
//!
//! 落盘位置：`app_data_dir/models/<roleId>/<kind>/<stem>/…`，导入时同角色同类型旧资产会被替换。
//! WebView 通过 Tauri asset 协议（`convertFileSrc`）读取这些绝对路径。

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use tauri::Manager;

/// 单个模型包最多解出的文件数 / 字节数 / 目录深度，防止恶意压缩包打满磁盘。
const MAX_FILES: usize = 8192;
const MAX_BYTES: u64 = 512 * 1024 * 1024;
const MAX_DEPTH: usize = 16;

const NO_MODEL_HINT: &str =
  "未在所选内容中识别到可用的舞台模型：Live2D 需要 *.model3.json（含贴图与 moc3），VRM/glTF 需要 *.vrm / *.glb / *.gltf，自定义绑定需要声明 \"format\": \"custom-2d-mesh-rig-v1\" 的 RIG JSON。\n仅含 .cmo3（Cubism 编辑器工程）或单独的 .moc3（缺少贴图与配置）无法直接运行。";

/// 自定义 2D 网格绑定的格式标识（RIG）。
const RIG_FORMAT_MARKER: &str = "custom-2d-mesh-rig-v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StageAssetKind {
  Live2d,
  Vrm,
  /// 自定义 2D 网格绑定（JSON + parts/*.png），如 `custom-2d-mesh-rig-v1`。
  Rig,
}

impl StageAssetKind {
  fn dir_name(self) -> &'static str {
    match self {
      StageAssetKind::Live2d => "live2d",
      StageAssetKind::Vrm => "vrm",
      StageAssetKind::Rig => "rig",
    }
  }
}

/// 用户在原生对话框里选中的来源（文件或目录），前端拿到后再调用 import_stage_model。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedStageSource {
  pub path: String,
  pub name: String,
  #[serde(default)]
  pub size_bytes: u64,
}

/// 导入结果，写回角色卡 `stageModel.local`。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageModelAsset {
  pub kind: StageAssetKind,
  /// 入口文件绝对路径（`*.model3.json` / `*.vrm` / `*.glb` / `*.gltf`）
  pub entry_path: String,
  pub display_name: String,
  pub size_bytes: u64,
  pub imported_at: u64,
}

fn now_secs() -> u64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_secs())
    .unwrap_or(0)
}

fn role_models_dir(app: &tauri::AppHandle, role_id: &str) -> Result<PathBuf, String> {
  let base = app.path().app_data_dir().map_err(|e| e.to_string())?.join("models");
  Ok(base.join(crate::sanitize_id(role_id)?))
}

/// 把任意展示名清洗成安全的单级目录名（保留 Unicode 字母数字与 - _）。
fn sanitize_stem(raw: &str, fallback: &str) -> String {
  let cleaned: String = raw
    .trim()
    .chars()
    .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
    .collect();
  let trimmed = cleaned.trim_matches('_').to_string();
  if trimmed.is_empty() {
    fallback.to_string()
  } else {
    trimmed
  }
}

fn ext_of(name: &str) -> String {
  match name.rsplit_once('.') {
    Some((_, ext)) => ext.to_lowercase(),
    None => String::new(),
  }
}

fn parent_rel(rel: &Path) -> PathBuf {
  rel.parent().map(|p| p.to_path_buf()).unwrap_or_default()
}

/// 只取前 256KB 判断是否为自定义绑定清单，避免为识别而吞掉巨大 JSON。
fn is_rig_manifest_text(bytes: &[u8]) -> bool {
  const MAX_PROBE: usize = 256 * 1024;
  let slice = &bytes[..bytes.len().min(MAX_PROBE)];
  String::from_utf8_lossy(slice).contains(RIG_FORMAT_MARKER)
}

/// 候选 RIG 清单：所有 *.json，按目录深度与字典序稳定排序。
fn find_rig_entries(entries: &[String]) -> Vec<&String> {
  let mut cands: Vec<&String> = entries.iter().filter(|n| ext_of(n) == "json").collect();
  cands.sort_by(|a, b| a.split('/').count().cmp(&b.split('/').count()).then_with(|| a.cmp(b)));
  cands
}

fn rig_plan(entry_rel: PathBuf, with_siblings: bool) -> ImportPlan {
  ImportPlan {
    kind: StageAssetKind::Rig,
    unit_rel: parent_rel(&entry_rel),
    entry_rel,
    with_siblings,
  }
}

/// 在有根条目列表里识别入口模型。返回 (类型, 单元目录相对路径, 入口相对路径)。
fn detect_entry(entries: &[String]) -> Option<(StageAssetKind, PathBuf, PathBuf)> {
  let mut live2d: Vec<&String> = entries.iter().filter(|n| n.to_lowercase().ends_with(".model3.json")).collect();
  live2d.sort_by_key(|p| p.split('/').count());

  if let Some(entry) = live2d.into_iter().next() {
    let entry = PathBuf::from(entry);
    let unit = parent_rel(&entry);
    return Some((StageAssetKind::Live2d, unit, entry));
  }

  // VRM 优先，其次 glb / gltf；同级下取名字典序，保证结果稳定。
  let mut candidates: Vec<(u8, &String)> = Vec::new();
  for name in entries {
    let rank = match ext_of(name).as_str() {
      "vrm" => Some(0u8),
      "glb" => Some(1),
      "gltf" => Some(2),
      _ => None,
    };
    if let Some(rank) = rank {
      candidates.push((rank, name));
    }
  }
  candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(b.1)));

  candidates
    .into_iter()
    .next()
    .map(|(_, entry)| {
      // 复制入口所在目录，保留 .gltf 的外部贴图/bin 等相对引用资源。
      let entry = PathBuf::from(entry);
      let unit = parent_rel(&entry);
      (StageAssetKind::Vrm, unit, entry)
    })
}

struct CopyBudget {
  files: usize,
  bytes: u64,
}

impl CopyBudget {
  fn new() -> Self {
    CopyBudget { files: 0, bytes: 0 }
  }

  fn add_file(&mut self, len: u64) -> Result<(), String> {
    self.files += 1;
    self.bytes += len;
    if self.files > MAX_FILES {
      return Err("模型包文件数超过安全上限".to_string());
    }
    if self.bytes > MAX_BYTES {
      return Err("模型包体积超过 512MB 安全上限".to_string());
    }
    Ok(())
  }
}

fn copy_file_with_budget(src: &Path, dst: &Path, budget: &mut CopyBudget) -> Result<u64, String> {
  let meta = fs::metadata(src).map_err(|e| format!("读取文件失败：{e}"))?;
  budget.add_file(meta.len())?;
  if let Some(parent) = dst.parent() {
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
  }
  fs::copy(src, dst).map_err(|e| format!("写入模型文件失败：{e}"))?;
  Ok(meta.len())
}

fn walk_copy_dir(src: &Path, dst: &Path, budget: &mut CopyBudget) -> Result<(), String> {
  let mut entries: Vec<_> = fs::read_dir(src)
    .map_err(|e| format!("读取目录失败：{e}"))?
    .flatten()
    .collect();
  entries.sort_by_key(|e| e.file_name());
  for entry in entries {
    let path = entry.path();
    let meta = match fs::symlink_metadata(&path) {
      Ok(m) => m,
      Err(_) => continue,
    };
    if meta.file_type().is_symlink() {
      continue;
    }
    let target = dst.join(entry.file_name());
    if meta.is_dir() {
      fs::create_dir_all(&target).map_err(|e| e.to_string())?;
      walk_copy_dir(&path, &target, budget)?;
    } else {
      copy_file_with_budget(&path, &target, budget)?;
    }
  }
  Ok(())
}

/// 递归扫描目录，产出相对路径列表（限制深度与文件数）。
fn scan_dir(root: &Path, base: &Path, out: &mut Vec<String>, depth: usize) -> Result<(), String> {
  if depth > MAX_DEPTH {
    return Err("模型目录层级过深，已超过安全上限".to_string());
  }
  let mut entries: Vec<_> = fs::read_dir(base)
    .map_err(|e| format!("读取目录失败：{e}"))?
    .flatten()
    .collect();
  entries.sort_by_key(|e| e.file_name());
  for entry in entries {
    let path = entry.path();
    let meta = match fs::symlink_metadata(&path) {
      Ok(m) => m,
      Err(_) => continue,
    };
    if meta.file_type().is_symlink() {
      continue;
    }
    let rel = path.strip_prefix(root).unwrap_or(&path);
    if meta.is_dir() {
      scan_dir(root, &path, out, depth + 1)?;
    } else {
      out.push(rel.to_string_lossy().replace('\\', "/"));
      if out.len() > MAX_FILES {
        return Err("模型目录文件过多，已超过安全上限".to_string());
      }
    }
  }
  Ok(())
}

/// 复制「单元目录」整棵子树到 dest，保持相对结构。
fn copy_unit_dir(unit_abs: &Path, dest: &Path, budget: &mut CopyBudget) -> Result<(), String> {
  fs::create_dir_all(dest).map_err(|e| e.to_string())?;
  walk_copy_dir(unit_abs, dest, budget)
}

/// RIG 单文件导入：入口 JSON + 同目录兄弟文件 + 一级子目录（`parts/` 等贴图目录）。
/// 显式跳过 dest 自身，防止用户恰好把模型放在导入目标内时无限递归。
fn copy_rig_unit(source: &Path, dest: &Path, budget: &mut CopyBudget) -> Result<(), String> {
  let parent = source.parent().ok_or_else(|| "RIG 清单没有可复制的父目录".to_string())?;
  fs::create_dir_all(dest).map_err(|e| e.to_string())?;
  let mut entries: Vec<_> = fs::read_dir(parent)
    .map_err(|e| format!("读取模型目录失败：{e}"))?
    .flatten()
    .collect();
  entries.sort_by_key(|e| e.file_name());
  for entry in entries {
    let path = entry.path();
    let meta = match fs::symlink_metadata(&path) {
      Ok(m) => m,
      Err(_) => continue,
    };
    if meta.file_type().is_symlink() || path == source {
      continue;
    }
    // dest 自身及其内部条目直接跳过（例如来源目录恰好是导入目标）。
    if path.starts_with(dest) {
      continue;
    }
    let target = dest.join(entry.file_name());
    if meta.is_dir() {
      walk_copy_dir(&path, &target, budget)?;
    } else {
      copy_file_with_budget(&path, &target, budget)?;
    }
  }
  Ok(())
}

/// 只复制父目录里的兄弟文件（用于 .gltf / .model3.json 同级资源，不深挖子目录）。
fn copy_sibling_files(source: &Path, dest: &Path, budget: &mut CopyBudget) -> Result<(), String> {
  let parent = match source.parent() {
    Some(p) => p,
    None => return Ok(()),
  };
  fs::create_dir_all(dest).map_err(|e| e.to_string())?;
  let mut entries: Vec<_> = fs::read_dir(parent)
    .map_err(|e| format!("读取模型目录失败：{e}"))?
    .flatten()
    .collect();
  entries.sort_by_key(|e| e.file_name());
  for entry in entries {
    let path = entry.path();
    let meta = match fs::symlink_metadata(&path) {
      Ok(m) => m,
      Err(_) => continue,
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
      continue;
    }
    if path == source {
      continue;
    }
    copy_file_with_budget(&path, &dest.join(entry.file_name()), budget)?;
  }
  Ok(())
}

/// 导入计划：先识别，再决定往哪写。
struct ImportPlan {
  kind: StageAssetKind,
  /// 单元目录相对路径（相对来源根），空表示「整个来源」。
  unit_rel: PathBuf,
  /// 入口相对路径（相对来源根）。
  entry_rel: PathBuf,
  with_siblings: bool,
}

fn plan_for_directory(source: &Path) -> Result<ImportPlan, String> {
  let mut entries = Vec::new();
  scan_dir(source, source, &mut entries, 0)?;
  if let Some((kind, unit_rel, entry_rel)) = detect_entry(&entries) {
    return Ok(ImportPlan { kind, unit_rel, entry_rel, with_siblings: false });
  }
  for rel in find_rig_entries(&entries) {
    if let Ok(bytes) = fs::read(source.join(rel)) {
      if is_rig_manifest_text(&bytes) {
        return Ok(rig_plan(PathBuf::from(rel), false));
      }
    }
  }
  Err(NO_MODEL_HINT.to_string())
}

fn plan_for_zip(source: &Path) -> Result<ImportPlan, String> {
  let file = fs::File::open(source).map_err(|e| format!("打开压缩包失败：{e}"))?;
  let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("解压失败（不是有效 ZIP）：{e}"))?;
  let mut names: Vec<String> = Vec::new();
  for i in 0..archive.len() {
    if let Ok(entry) = archive.by_index(i) {
      if entry.is_dir() {
        continue;
      }
      if let Some(name) = entry.enclosed_name() {
        if let Some(safe) = safe_entry_name(name) {
          names.push(safe);
        }
      }
    }
  }
  if let Some((kind, unit_rel, entry_rel)) = detect_entry(&names) {
    return Ok(ImportPlan { kind, unit_rel, entry_rel, with_siblings: false });
  }
  for rel in find_rig_entries(&names) {
    // 在压缩包里按名字找到对应条目并读取内容做 RIG 识别。
    for i in 0..archive.len() {
      let mut buf = Vec::new();
      let matches = match archive.by_index(i) {
        Ok(mut e) => {
          if e.is_dir() {
            continue;
          }
          let matches = e
            .enclosed_name()
            .map(|p| p.to_string_lossy().replace('\\', "/") == *rel)
            .unwrap_or(false);
          if matches {
            let _ = e.read_to_end(&mut buf);
          }
          matches
        }
        Err(_) => continue,
      };
      if matches && is_rig_manifest_text(&buf) {
        return Ok(rig_plan(PathBuf::from(rel), false));
      }
    }
  }
  Err(NO_MODEL_HINT.to_string())
}

fn plan_for_file(source: &Path) -> Result<ImportPlan, String> {
  let file_name = source
    .file_name()
    .and_then(|n| n.to_str())
    .ok_or_else(|| "无法读取所选文件名".to_string())?
    .to_string();
  let lower = file_name.to_lowercase();
  let ext = ext_of(&file_name);
  let (kind, with_siblings) = if lower.ends_with(".model3.json") {
    (StageAssetKind::Live2d, true)
  } else if ext == "vrm" || ext == "glb" || ext == "gltf" {
    (StageAssetKind::Vrm, ext != "vrm")
  } else if ext == "json" {
    let bytes = fs::read(source).map_err(|e| format!("读取模型描述失败：{e}"))?;
    if !is_rig_manifest_text(&bytes) {
      return Err(NO_MODEL_HINT.to_string());
    }
    (StageAssetKind::Rig, true)
  } else {
    return Err(NO_MODEL_HINT.to_string());
  };
  Ok(ImportPlan {
    kind,
    unit_rel: PathBuf::new(),
    entry_rel: PathBuf::from(file_name),
    with_siblings,
  })
}

fn safe_entry_name(path: &Path) -> Option<String> {
  // zip crate 的 enclosed_name 已保证不含 `..` / 盘符，这里再做一次防御性校验。
  for comp in path.components() {
    match comp {
      Component::Normal(_) | Component::CurDir => {}
      _ => return None,
    }
  }
  Some(path.to_string_lossy().replace('\\', "/"))
}

/// 执行导入，返回 (入口绝对路径, 复制总字节)。
fn execute_plan(source: &Path, plan: &ImportPlan, dest: &Path) -> Result<(PathBuf, u64), String> {
  let mut budget = CopyBudget::new();
  let is_dir = fs::metadata(source).map_err(|e| format!("读取所选来源失败：{e}"))?.is_dir();
  let ext = ext_of(&source.to_string_lossy());

  if is_dir {
    let unit_abs = if plan.unit_rel.as_os_str().is_empty() {
      source.to_path_buf()
    } else {
      source.join(&plan.unit_rel)
    };
    copy_unit_dir(&unit_abs, dest, &mut budget)?;
  } else if ext == "zip" {
    extract_zip_unit(source, plan, dest, &mut budget)?;
  } else {
    fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let file_name = source
      .file_name()
      .and_then(|n| n.to_str())
      .ok_or_else(|| "无法读取所选文件名".to_string())?;
    copy_file_with_budget(source, &dest.join(file_name), &mut budget)?;
    if plan.kind == StageAssetKind::Rig {
      // RIG 的贴图在 parts/ 子目录里，单文件导入需要连同整个父目录一起复制。
      copy_rig_unit(source, dest, &mut budget)?;
    } else if plan.with_siblings {
      copy_sibling_files(source, dest, &mut budget)?;
    }
  }

  let entry_rel = plan
    .entry_rel
    .strip_prefix(&plan.unit_rel)
    .ok()
    .map(|p| p.to_path_buf())
    .unwrap_or_else(|| plan.entry_rel.clone());
  let entry_abs = dest.join(&entry_rel);

  Ok((entry_abs, budget.bytes))
}

fn extract_zip_unit(
  source: &Path,
  plan: &ImportPlan,
  dest: &Path,
  budget: &mut CopyBudget,
) -> Result<(), String> {
  let file = fs::File::open(source).map_err(|e| format!("打开压缩包失败：{e}"))?;
  let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("解压失败（不是有效 ZIP）：{e}"))?;
  let prefix = if plan.unit_rel.as_os_str().is_empty() {
    String::new()
  } else {
    format!("{}/", plan.unit_rel.to_string_lossy().replace('\\', "/"))
  };

  fs::create_dir_all(dest).map_err(|e| e.to_string())?;
  for i in 0..archive.len() {
    let mut entry = match archive.by_index(i) {
      Ok(e) => e,
      Err(_) => continue,
    };
    if entry.is_dir() {
      continue;
    }
    let safe = match entry.enclosed_name() {
      Some(p) => p,
      None => continue,
    };
    let rel_str = safe.to_string_lossy().replace('\\', "/");
    let item_rel = if prefix.is_empty() {
      rel_str.as_str()
    } else {
      match rel_str.strip_prefix(&prefix) {
        Some(rest) => rest,
        None => continue,
      }
    };
    if item_rel.is_empty() || item_rel.starts_with('/') {
      continue;
    }
    // 二次防御：只接受纯 Normal 分量，杜绝任何越界写法。
    let relative = match safe_entry_name(Path::new(item_rel)) {
      Some(r) => r,
      None => continue,
    };
    let target = dest.join(&relative);
    if let Some(parent) = target.parent() {
      fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut buf = Vec::new();
    entry.read_to_end(&mut buf).map_err(|e| format!("解压内容失败：{e}"))?;
    budget.add_file(buf.len() as u64)?;
    fs::write(&target, &buf).map_err(|e| format!("写入模型文件失败：{e}"))?;
  }
  Ok(())
}

fn stem_for(source: &PickedStageSource) -> String {
  let raw = Path::new(&source.path)
    .file_stem()
    .and_then(|s| s.to_str())
    .unwrap_or("")
    .trim_end_matches(".model3")
    .trim_end_matches(".model");
  sanitize_stem(if raw.is_empty() { &source.name } else { raw }, "stage-model")
}

#[cfg(desktop)]
fn pick_via_rfd(kind: &str) -> Result<Option<PickedStageSource>, String> {
  use rfd::FileDialog;
  let picked = if kind == "dir" {
    FileDialog::new().pick_folder()
  } else {
    FileDialog::new()
      .add_filter("舞台模型包", &["zip", "vrm", "glb", "gltf", "json"])
      .add_filter("所有文件", &["*"])
      .pick_file()
  };

  let path = match picked {
    Some(p) => p,
    None => return Ok(None),
  };
  let name = path
    .file_name()
    .and_then(|n| n.to_str())
    .map(|s| s.to_string())
    .unwrap_or_else(|| "model".to_string());
  let size_bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
  Ok(Some(PickedStageSource {
    path: path.to_string_lossy().to_string(),
    name,
    size_bytes,
  }))
}

#[cfg(not(desktop))]
fn pick_via_rfd(_kind: &str) -> Result<Option<PickedStageSource>, String> {
  Err("移动端暂不支持系统文件选择器，请使用 URL 方式加载模型。".to_string())
}

/// 打开原生文件/目录选择器。取消时返回 null。
pub fn pick_stage_model_source_impl(kind: String) -> Result<Option<PickedStageSource>, String> {
  let normalized = if kind == "dir" { "dir" } else { "file" };
  pick_via_rfd(normalized)
}

fn do_import(app: &tauri::AppHandle, role_id: &str, source: &PickedStageSource) -> Result<StageModelAsset, String> {
  let src = PathBuf::from(&source.path);
  let meta = fs::symlink_metadata(&src).map_err(|e| format!("读取所选来源失败：{e}"))?;
  let file_name = src
    .file_name()
    .and_then(|n| n.to_str())
    .unwrap_or("")
    .to_string();

  let plan = if meta.is_dir() {
    plan_for_directory(&src)?
  } else if ext_of(&file_name) == "zip" {
    plan_for_zip(&src)?
  } else {
    plan_for_file(&src)?
  };

  let role_dir = role_models_dir(app, role_id)?;
  let dest = role_dir.join(plan.kind.dir_name()).join(stem_for(source));

  // 同角色同类型重复导入直接替换，避免残留上一份模型的散件。
  if dest.exists() {
    fs::remove_dir_all(&dest).map_err(|e| format!("清理旧模型失败：{e}"))?;
  }

  let (entry_path, size_bytes) = execute_plan(&src, &plan, &dest)?;

  Ok(StageModelAsset {
    kind: plan.kind,
    entry_path: entry_path.to_string_lossy().to_string(),
    display_name: source.name.clone(),
    size_bytes,
    imported_at: now_secs(),
  })
}

/// 导入本地舞台模型（ZIP 包 / RIG 目录 / 单文件），按角色隔离落盘并返回可渲染的入口信息。
pub async fn import_stage_model_impl(
  app: tauri::AppHandle,
  role_id: String,
  source: PickedStageSource,
) -> Result<StageModelAsset, String> {
  tauri::async_runtime::spawn_blocking(move || do_import(&app, &role_id, &source))
    .await
    .map_err(|e| e.to_string())?
}

/// 删除该角色的本地模型资产（用于 UI 上的「移除本地模型」）。
pub async fn delete_stage_model_impl(app: tauri::AppHandle, role_id: String) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    let dir = role_models_dir(&app, &role_id)?;
    if dir.exists() {
      fs::remove_dir_all(&dir).map_err(|e| format!("删除本地模型失败：{e}"))?;
    }
    Ok(())
  })
  .await
  .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
  use super::*;

  fn names(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
  }

  #[test]
  fn detects_live2d_entry_and_parent_unit() {
    let (kind, unit, entry) = detect_entry(&names(&[
      "char/char.moc3",
      "char/textures/a.png",
      "char/char.model3.json",
    ]))
    .expect("should detect live2d");
    assert_eq!(kind, StageAssetKind::Live2d);
    assert_eq!(unit, PathBuf::from("char"));
    assert_eq!(entry, PathBuf::from("char/char.model3.json"));
  }

  #[test]
  fn detects_vrm_from_single_file() {
    let (kind, unit, entry) =
      detect_entry(&names(&["avatar.vrm"])).expect("should detect vrm");
    assert_eq!(kind, StageAssetKind::Vrm);
    assert_eq!(unit, PathBuf::new());
    assert_eq!(entry, PathBuf::from("avatar.vrm"));
  }

  #[test]
  fn prefers_live2d_over_vrm_when_both_present() {
    let detected = detect_entry(&names(&["a/model.model3.json", "b/avatar.vrm"]))
      .expect("should detect something");
    assert_eq!(detected.0, StageAssetKind::Live2d);
  }

  #[test]
  fn rejects_cmo3_only_packages() {
    assert!(detect_entry(&names(&["char.cmo3", "readme.txt"])).is_none());
    assert!(detect_entry(&names(&["char.moc3"])).is_none());
  }

  #[test]
  fn sanitizes_stems_for_filesystem() {
    assert_eq!(sanitize_stem("../../etc/passwd", "fallback"), "etc_passwd");
    assert_eq!(sanitize_stem("林晚 model", "fallback"), "林晚_model");
    assert_eq!(sanitize_stem("...", "fallback"), "fallback");
  }

  #[test]
  fn strips_zip_unit_prefix_from_entry() {
    let plan = ImportPlan {
      kind: StageAssetKind::Live2d,
      unit_rel: PathBuf::from("char"),
      entry_rel: PathBuf::from("char/char.model3.json"),
      with_siblings: false,
    };
    let rel = plan
      .entry_rel
      .strip_prefix(&plan.unit_rel)
      .ok()
      .map(|p| p.to_path_buf())
      .unwrap_or_else(|| plan.entry_rel.clone());
    assert_eq!(rel, PathBuf::from("char.model3.json"));
  }

  #[test]
  fn recognizes_custom_rig_directory() {
    let base = std::env::temp_dir().join(format!(
      "starlore-rig-dir-{}-{}",
      std::process::id(),
      line!()
    ));
    let _ = fs::remove_dir_all(&base);
    fs::create_dir_all(base.join("parts")).unwrap();
    fs::write(
      base.join("rig.json"),
      r#"{ "format": "custom-2d-mesh-rig-v1", "canvasWidth": 876, "canvasHeight": 1168 }"#,
    )
    .unwrap();
    fs::write(base.join("parts").join("face.png"), b"png").unwrap();

    let plan = plan_for_directory(&base).expect("自定义 RIG 目录应被识别");
    assert_eq!(plan.kind, StageAssetKind::Rig);
    assert_eq!(plan.entry_rel, PathBuf::from("rig.json"));
    assert_eq!(plan.unit_rel, PathBuf::new());

    let _ = fs::remove_dir_all(&base);
  }

  #[test]
  fn recognizes_single_rig_json_and_copies_parts_as_siblings() {
    let base = std::env::temp_dir().join(format!(
      "starlore-rig-file-{}-{}",
      std::process::id(),
      line!()
    ));
    let _ = fs::remove_dir_all(&base);
    fs::create_dir_all(base.join("parts")).unwrap();
    let file = base.join("role rig.json");
    fs::write(&file, br#"{ "format": "custom-2d-mesh-rig-v1" }"#).unwrap();

    let plan = plan_for_file(&file).expect("单个 RIG JSON 应被识别");
    assert_eq!(plan.kind, StageAssetKind::Rig);
    assert!(plan.with_siblings, "RIG 需要连同 parts 兄弟文件一起复制");

    let _ = fs::remove_dir_all(&base);
  }

  #[test]
  fn single_rig_file_import_copies_parts_subdirectory() {
    let base = std::env::temp_dir().join(format!(
      "starlore-rig-exec-{}-{}",
      std::process::id(),
      line!()
    ));
    let _ = fs::remove_dir_all(&base);
    fs::create_dir_all(base.join("parts")).unwrap();
    let file = base.join("rig.json");
    fs::write(&file, br#"{ "format": "custom-2d-mesh-rig-v1" }"#).unwrap();
    fs::write(base.join("parts").join("face.png"), b"png").unwrap();

    let source = PickedStageSource {
      path: file.to_string_lossy().to_string(),
      name: "rig.json".to_string(),
      size_bytes: 0,
    };
    let plan = plan_for_file(&file).unwrap();
    let dest = base.join("dest");
    let (entry, bytes) = execute_plan(Path::new(&source.path), &plan, &dest).unwrap();
    assert_eq!(entry, dest.join("rig.json"));
    assert!(dest.join("parts").join("face.png").exists());
    assert!(bytes > 0);

    let _ = fs::remove_dir_all(&base);
  }

  #[test]
  fn rejects_plain_json_without_rig_marker() {
    let base = std::env::temp_dir().join(format!(
      "starlore-not-rig-{}-{}",
      std::process::id(),
      line!()
    ));
    let _ = fs::remove_dir_all(&base);
    fs::create_dir_all(&base).unwrap();
    let file = base.join("config.json");
    fs::write(&file, br#"{ "hello": "world" }"#).unwrap();

    let err = plan_for_file(&file)
      .err()
      .expect("普通 JSON 不应被当作模型");
    assert!(err.contains("未在所选内容中识别到可用的舞台模型"));

    let _ = fs::remove_dir_all(&base);
  }
}
