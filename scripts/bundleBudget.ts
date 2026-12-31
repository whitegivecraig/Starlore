#!/usr/bin/env node
/**
 * 首屏字节预算门禁（Bundle Budget）
 *
 * 为什么要有：主包曾经一路涨到 365 KB raw / 122 KB gzip，而「哪一块该懒加载」
 * 只靠肉眼和行数判断会反复犯错（实测过：按行数猜会把早已懒加载的模块再改一遍）。
 * 这里把结果固化成数字，超预算直接失败，避免下次悄悄涨回去。
 *
 * 只读 `dist/assets` 里的真实产物，不参与打包过程；CI 里在 `npm run build` 之后跑。
 * 单独执行：
 *   npm run check:budget
 *   npm run check:budget -- --verbose   # 打印每个分块的体积
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export interface ChunkSize {
  file: string;
  rawBytes: number;
  gzipBytes: number;
}

export interface BudgetLimits {
  /** 入口 JS 主包 gzip 上限 */
  entryGzip: number;
  /** 入口 CSS gzip 上限 */
  cssGzip: number;
  /** 首屏同步加载的 JS（入口 + vendor 分块）合计 gzip 上限 */
  firstScreenGzip: number;
}

/**
 * 棘轮预算：只降不升（UI 大改版经评审可记录原因后小幅上调，再随下次减重收回）。
 * v0.5.9 把主包从 122 KB gzip 压到 115.3 KB（房间协议 / 沙盒 / 音频三处改按需加载），钉在 116 KB；
 * v0.7.4 把存档列表 / 顶栏 / 舞台层 / 底部浮层改按需加载后实测 91.6 KB（首屏同步 169.7 KB），
 * 这里收紧到 94 KB / 174 KB，只留约 2～4 KB 安全余量。
 * v0.8.1 剧场与 AI 管家 UI 改版（VN 舞台、导演台、AI 管家两栏化、消息头像、好感进度条）：
 * 实测入口 JS 94.3 KB、入口 CSS 14.8 KB、首屏同步 JS 172.6 KB，按实测 + 最小余量上调到 95 / 15 KB，
 * 首屏同步 JS 预算维持 174 KB 不变。
 */
export const DEFAULT_BUDGETS: BudgetLimits = {
  entryGzip: 95 * 1024,
  cssGzip: 15 * 1024,
  firstScreenGzip: 174 * 1024,
};

export interface BudgetInput {
  entry?: ChunkSize;
  css?: ChunkSize;
  /** 首屏同步加载的其它 JS 分块（react / icons / vendor） */
  syncChunks: ChunkSize[];
}

export interface BudgetViolation {
  metric: 'entryGzip' | 'cssGzip' | 'firstScreenGzip';
  label: string;
  actual: number;
  limit: number;
}

/** 纯判定：不读文件，便于单测 */
export function evaluateBudget(
  input: BudgetInput,
  limits: BudgetLimits = DEFAULT_BUDGETS
): { violations: BudgetViolation[]; totals: { entry: number; css: number; firstScreen: number } } {
  const entry = input.entry?.gzipBytes ?? 0;
  const css = input.css?.gzipBytes ?? 0;
  const firstScreen = entry + input.syncChunks.reduce((sum, chunk) => sum + chunk.gzipBytes, 0);
  const violations: BudgetViolation[] = [];
  if (input.entry && entry > limits.entryGzip) {
    violations.push({
      metric: 'entryGzip',
      label: `入口主包 ${input.entry.file}`,
      actual: entry,
      limit: limits.entryGzip,
    });
  }
  if (input.css && css > limits.cssGzip) {
    violations.push({
      metric: 'cssGzip',
      label: `入口样式 ${input.css.file}`,
      actual: css,
      limit: limits.cssGzip,
    });
  }
  if (firstScreen > limits.firstScreenGzip) {
    violations.push({
      metric: 'firstScreenGzip',
      label: '首屏同步 JS 合计',
      actual: firstScreen,
      limit: limits.firstScreenGzip,
    });
  }
  return { violations, totals: { entry, css, firstScreen } };
}

/** 首屏同步加载的分块：与 vite.config.ts 的 codeSplitting 分组保持一致 */
export const SYNC_CHUNK_PATTERNS = [/^react-.*\.js$/, /^icons-.*\.js$/, /^vendor-.*\.js$/];

function gzipSize(file: string): number {
  return zlib.gzipSync(fs.readFileSync(file), { level: 9 }).length;
}

export function collectBudgetInput(assetsDir: string): BudgetInput {
  const files = fs.readdirSync(assetsDir);
  const stat = (file: string): ChunkSize => {
    const full = path.join(assetsDir, file);
    const rawBytes = fs.statSync(full).size;
    return { file, rawBytes, gzipBytes: gzipSize(full) };
  };
  const entryName = files.find((f) => /^index-.*\.js$/.test(f));
  const cssName = files.find((f) => /^index-.*\.css$/.test(f));
  return {
    entry: entryName ? stat(entryName) : undefined,
    css: cssName ? stat(cssName) : undefined,
    syncChunks: files.filter((f) => SYNC_CHUNK_PATTERNS.some((p) => p.test(f))).map(stat),
  };
}

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;

function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const assetsDir = path.resolve(here, '..', 'dist', 'assets');
  if (!fs.existsSync(assetsDir)) {
    console.log(`[budget] 未找到 ${assetsDir}，先跑 npm run build；本次跳过（不算失败）`);
    return;
  }
  const input = collectBudgetInput(assetsDir);
  const { violations, totals } = evaluateBudget(input);
  const verbose = process.argv.includes('--verbose');

  console.log('首屏字节预算（gzip）');
  console.log(`  入口 JS：${kb(totals.entry)} / 预算 ${kb(DEFAULT_BUDGETS.entryGzip)}`);
  console.log(`  入口 CSS：${kb(totals.css)} / 预算 ${kb(DEFAULT_BUDGETS.cssGzip)}`);
  console.log(`  首屏同步 JS 合计：${kb(totals.firstScreen)} / 预算 ${kb(DEFAULT_BUDGETS.firstScreenGzip)}`);
  if (verbose) {
    for (const chunk of [input.entry, ...input.syncChunks].filter(Boolean) as ChunkSize[]) {
      console.log(`    · ${chunk.file}  raw ${kb(chunk.rawBytes)}  gzip ${kb(chunk.gzipBytes)}`);
    }
  }

  if (violations.length > 0) {
    console.error('\n✗ 超出预算：');
    for (const v of violations) {
      console.error(`  - ${v.label}：${kb(v.actual)} > ${kb(v.limit)}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log('✓ 首屏字节全部在预算内');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}