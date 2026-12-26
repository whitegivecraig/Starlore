/**
 * 分片「上一版」的读写在文件层实现（v0.7.4 M1）。
 *
 * OPFS 私有镜像与「绑定本地备份文件夹」都是分片 JSON 文件，都用
 * `getFileHandle(name, {create}) → getFile()/createWritable()` 这套接口，
 * 所以同一套轮转逻辑对两者通用（结构类型，不依赖具体句柄类）。
 *
 * 铁律：轮转 `.prev` 失败绝不能阻断本次正文写入 —— 只是「上一版」没保住，存档照常落盘。
 */

import { prevShardName, shouldRotate } from './shardRotation.ts';

export interface ShardFsFile {
  getFile(): Promise<{ text(): Promise<string> }>;
  createWritable(): Promise<{
    write(data: string): Promise<void>;
    close(): Promise<void>;
  }>;
}

export interface ShardFsDir {
  getFileHandle(name: string, options?: { create?: boolean }): Promise<ShardFsFile>;
}

/** 每个文件最近一次轮转的时间（内存态）：进程重新启动后第一次写就会轮转，正好留住上次的版本 */
const lastRotateAt = new Map<string, number>();

export async function readShardText(dir: ShardFsDir, name: string): Promise<string | null> {
  try {
    const fh = await dir.getFileHandle(name, { create: false });
    const file = await fh.getFile();
    return await file.text();
  } catch {
    return null;
  }
}

async function writeShardText(dir: ShardFsDir, name: string, content: string): Promise<void> {
  const fh = await dir.getFileHandle(name, { create: true });
  const writable = await fh.createWritable();
  await writable.write(content);
  await writable.close();
}

/**
 * 写分片：覆盖前按节流把旧内容存成 `<name>.prev.json`。
 * 同一分片在一个时间窗内只轮转一次，保证 .prev 是「一个像样的旧版本」而不是刚写的上一步。
 */
export async function writeShardWithPrev(
  dir: ShardFsDir,
  name: string,
  content: string,
  opts?: { now?: number; minIntervalMs?: number }
): Promise<void> {
  const now = opts?.now ?? Date.now();
  const prevName = prevShardName(name);
  if (prevName) {
    try {
      const prevText = await readShardText(dir, name);
      if (shouldRotate(prevText, content, lastRotateAt.get(name) ?? 0, now, opts?.minIntervalMs)) {
        await writeShardText(dir, prevName, prevText as string);
        lastRotateAt.set(name, now);
      }
    } catch {
      /* 上一版没轮转成不影响正文写入 */
    }
  }
  await writeShardText(dir, name, content);
}

/** 读取分片：优先取 `<name>.prev.json`（回滚用），没有就退回当前版本 */
export async function readShardPreferPrev(dir: ShardFsDir, name: string): Promise<string | null> {
  const prevName = prevShardName(name);
  if (prevName) {
    const prevText = await readShardText(dir, prevName);
    if (typeof prevText === 'string') return prevText;
  }
  return readShardText(dir, name);
}

/** 单测用：清掉轮转节流时钟 */
export function resetShardRotateClock(): void {
  lastRotateAt.clear();
}