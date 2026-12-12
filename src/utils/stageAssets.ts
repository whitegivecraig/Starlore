/**
 * 本地舞台模型导入通道（桌面端）。
 *
 * Rust 侧提供 `pick_stage_model_source` / `import_stage_model` / `delete_stage_model` 三个命令：
 * 选文件（ZIP / VRM / glTF / model3.json / RIG JSON）或整个目录 → 格式探测 → 解包并按角色隔离落盘到
 * `app_data_dir/models/<roleId>/<kind>/<stem>/`。WebView 再用 Tauri asset 协议把入口文件的
 * 绝对路径转成可加载的 `http://asset.localhost/...` 地址。
 */

import type { StageModelLocalRef } from '../types/index.ts';

export interface StageModelSource {
  path: string;
  name: string;
  sizeBytes: number;
}

interface TauriInternals {
  invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  convertFileSrc?: (filePath: string) => string;
}

function getInternals(): TauriInternals | null {
  if (typeof window === 'undefined') return null;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  return internals ?? null;
}

/** 是否在 Starlore 桌面客户端内运行（具备原生导入与 asset 协议能力）。 */
export function isStageAssetAvailable(): boolean {
  const internals = getInternals();
  return typeof internals?.invoke === 'function' && typeof internals?.convertFileSrc === 'function';
}

/** 把 Rust 返回的入口绝对路径转成 WebView 可读取的 asset 协议地址。 */
export function toStageAssetUrl(entryPath: string): string {
  const convert = getInternals()?.convertFileSrc;
  if (typeof convert === 'function') return convert(entryPath);
  // 非 Tauri 环境（纯浏览器调试）下给出可诊断的占位地址，调用方应先用 isStageAssetAvailable 拦截。
  const segments = entryPath.split(/[\\/]+/).filter(Boolean).map(encodeURIComponent);
  return `http://asset.localhost/${segments.join('/')}`;
}

export async function pickStageModelSource(kind: 'file' | 'dir'): Promise<StageModelSource | null> {
  const invoke = getInternals()?.invoke;
  if (!invoke) throw new Error('当前环境不支持系统文件选择器');
  return await invoke<StageModelSource | null>('pick_stage_model_source', { kind });
}

export async function importStageModel(
  roleId: string,
  source: StageModelSource
): Promise<StageModelLocalRef> {
  const invoke = getInternals()?.invoke;
  if (!invoke) throw new Error('当前环境不支持本地模型导入');
  return await invoke<StageModelLocalRef>('import_stage_model', { roleId, source });
}

export async function removeStageModel(roleId: string): Promise<void> {
  const invoke = getInternals()?.invoke;
  if (!invoke) throw new Error('当前环境不支持本地模型管理');
  await invoke<void>('delete_stage_model', { roleId });
}

export function formatStageAssetSize(sizeBytes?: number): string {
  if (!sizeBytes || sizeBytes <= 0) return '';
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / 1024 / 1024).toFixed(1)} MB`;
}
