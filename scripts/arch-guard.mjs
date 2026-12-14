#!/usr/bin/env node
/**
 * 架构护栏（Architecture Guardrails）— 纯 Node.js ESM，零第三方依赖
 *
 * 三条红线：
 *   1. 单文件行数棘轮：src/ 下 .ts/.tsx 新增文件默认上限 500 行；存量超长文件记入
 *      scripts/arch-baseline.json，只准缩小，禁止超过「基线 + 10」。
 *   2. 纯逻辑层零 UI 反向依赖：src/utils/** 禁止 import react / react-dom /
 *      任何指向 components/ 的相对路径；src/types/** 禁止 import store / components / hooks。
 *   3. PersistedState Schema 守门：useAppStore.ts 的持久化字段必须在 stateNormalizer.ts
 *      中出现（归一化 / 旧存档兼容），少量运行期字段可用
 *      `// @arch-persist-whitelist <字段名>` 注释豁免。
 *
 * 用法：
 *   node scripts/arch-guard.mjs                    # 校验模式，违规退出码 1
 *   node scripts/arch-guard.mjs --update-baseline  # 收紧/刷新存量超长文件行数基线
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.dirname(SCRIPT_DIR);
const SRC_DIR = path.join(ROOT_DIR, 'src');
const BASELINE_PATH = path.join(SCRIPT_DIR, 'arch-baseline.json');

/** 新增文件的行数上限 */
const MAX_FILE_LINES = 500;
/** 存量基线的容忍增量：留少量修复缓冲，超出即判定为继续膨胀 */
const RATCHET_TOLERANCE = 10;

/** 分层 import 红线规则 */
const LAYER_RULES = [
  {
    label: 'src/utils/**',
    dir: path.join(SRC_DIR, 'utils'),
    forbidPackages: ['react', 'react-dom'],
    forbidSegments: ['components'],
    hint: '把 UI 相关逻辑移回 components/，或改为接收回调/参数的纯函数。',
  },
  {
    label: 'src/types/**',
    dir: path.join(SRC_DIR, 'types'),
    forbidPackages: [],
    forbidSegments: ['store', 'components', 'hooks'],
    hint: '类型层不得依赖实现层；把需要的最小类型就地声明，或用结构化约束替代。',
  },
];

/**
 * 存量豁免：仅用于「当前并发边界下不可修改」的历史遗留，每条必须写明原因。
 * 新增违规一律拦截，不允许再往这里加条目；遗留问题迁移完成后应删除对应豁免。
 */
const LEGACY_IMPORT_EXEMPTIONS = new Map([
  [
    'src/utils/lazyRetry.ts',
    {
      allowSpecifiers: ['react'],
      reason: 'React.lazy 包装器，调用方全部位于 components/；待迁至 UI 层后删除本豁免。',
    },
  ],
]);

/** 单行内联豁免注释：// arch-guard:allow-import <specifier>（需注明原因） */
const INLINE_ALLOW_RE = /\/\/[^\n]*arch-guard:allow-import\s+([^\s'"]+)/g;
/** PersistedState 字段白名单注释：// @arch-persist-whitelist <字段名>（纯内存/运行期字段用） */
const PERSIST_WHITELIST_RE = /@arch-persist-whitelist\s+([A-Za-z_$][\w$]*)/g;

/* ------------------------------- 基础工具 ------------------------------- */

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walkTsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTsFiles(abs));
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) out.push(abs);
  }
  return out.sort();
}

/** 与编辑器显示一致的行数：去掉结尾换行后按 \n 切分 */
function countLines(text) {
  if (text.length === 0) return 0;
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const body = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  return body.split('\n').length;
}

function collectSrcFiles() {
  return walkTsFiles(SRC_DIR).map((abs) => {
    const rel = toPosix(path.relative(ROOT_DIR, abs));
    return { rel, abs, lines: countLines(readFileSync(abs, 'utf8')) };
  });
}

/* --------------------------- 红线 2：反向依赖 --------------------------- */

/**
 * 提取一个文件里所有模块说明符（静态 import/export、副作用 import、
 * 动态 import() 与 require()）。按行扫描 `from '...'`，对多行 import 同样有效。
 */
function extractModuleSpecifiers(src) {
  const specs = [];
  src.split('\n').forEach((line, i) => {
    const fromMatch = line.match(/\bfrom\s*['"]([^'"]+)['"]/);
    if (fromMatch) specs.push({ specifier: fromMatch[1], line: i + 1 });
    const sideEffectMatch = line.match(/^\s*import\s*['"]([^'"]+)['"]/);
    if (sideEffectMatch) specs.push({ specifier: sideEffectMatch[1], line: i + 1 });
  });
  const dynamicRe = /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const m of src.matchAll(dynamicRe)) {
    specs.push({
      specifier: m[1],
      line: src.slice(0, m.index).split('\n').length,
    });
  }
  return specs;
}

/** 判断说明符是否命中该层的禁止项，返回可读描述或 null */
function describeForbidden(specifier, rule) {
  for (const pkg of rule.forbidPackages) {
    if (specifier === pkg || specifier.startsWith(`${pkg}/`)) return `UI 运行时包 ${pkg}`;
  }
  if (specifier.startsWith('.')) {
    const segments = specifier.replace(/\\/g, '/').split('/');
    for (const seg of rule.forbidSegments) {
      if (segments.includes(seg)) return `实现层目录 ../${seg}/`;
    }
  }
  return null;
}

function checkLayerRule(rule) {
  const violations = [];
  const exemptionsUsed = [];
  if (!existsSync(rule.dir)) return { violations, exemptionsUsed, fileCount: 0 };

  const files = walkTsFiles(rule.dir);
  for (const abs of files) {
    const rel = toPosix(path.relative(ROOT_DIR, abs));
    const src = readFileSync(abs, 'utf8');
    const inlineAllowed = new Set([...src.matchAll(INLINE_ALLOW_RE)].map((m) => m[1]));
    const legacy = LEGACY_IMPORT_EXEMPTIONS.get(rel);

    for (const { specifier, line } of extractModuleSpecifiers(src)) {
      const hit = describeForbidden(specifier, rule);
      if (!hit) continue;
      if (inlineAllowed.has(specifier)) continue;
      if (legacy && legacy.allowSpecifiers.includes(specifier)) {
        exemptionsUsed.push(`${rel}:${line} → '${specifier}'（存量豁免：${legacy.reason}）`);
        continue;
      }
      violations.push(
        `[反向依赖] ${rel}:${line} 在 ${rule.label} 中导入了被禁止的 ${hit}（'${specifier}'）。${rule.hint}`
      );
    }
  }
  return { violations, exemptionsUsed, fileCount: files.length };
}

/* ------------------------ 红线 3：Schema 守门 ------------------------ */

/** 截取 interface PersistedState 花括号体内的字段名（顶层字段，两格缩进 + 冒号） */
function extractPersistedFields(storeSrc) {
  const marker = storeSrc.indexOf('interface PersistedState');
  if (marker < 0) return null;
  const open = storeSrc.indexOf('{', marker);
  const end = storeSrc.indexOf('\n}', open);
  if (open < 0 || end < 0) return null;
  const body = storeSrc.slice(open + 1, end);
  const fields = [];
  const fieldRe = /^[ \t]+([A-Za-z_$][\w$]*)[ \t]*\??[ \t]*:/gm;
  for (const m of body.matchAll(fieldRe)) fields.push(m[1]);
  return fields;
}

function checkPersistedSchema() {
  const storePath = path.join(SRC_DIR, 'store/useAppStore.ts');
  const normalizerPath = path.join(SRC_DIR, 'store/stateNormalizer.ts');
  if (!existsSync(storePath) || !existsSync(normalizerPath)) {
    return {
      violations: ['缺少 src/store/useAppStore.ts 或 src/store/stateNormalizer.ts，无法执行 Schema 守门'],
      fieldCount: 0,
      whitelisted: [],
    };
  }

  const storeSrc = readFileSync(storePath, 'utf8');
  const normalizerSrc = readFileSync(normalizerPath, 'utf8');
  const fields = extractPersistedFields(storeSrc);
  if (!fields || fields.length === 0) {
    return {
      violations: ['在 src/store/useAppStore.ts 中找不到 interface PersistedState 定义'],
      fieldCount: 0,
      whitelisted: [],
    };
  }

  const whitelisted = [...storeSrc.matchAll(PERSIST_WHITELIST_RE)].map((m) => m[1]);
  const whitelistSet = new Set(whitelisted);
  const missing = fields.filter((field) => {
    if (whitelistSet.has(field)) return false;
    return !new RegExp(`\\b${field}\\b`).test(normalizerSrc);
  });

  const violations = missing.map(
    (field) =>
      `[Schema 守门] PersistedState.${field} 未在 src/store/stateNormalizer.ts 中归一化。` +
      `修复建议：在 normalizePersistedState 里补上旧存档缺省处理；若确属纯内存/运行期字段，` +
      `请在 useAppStore.ts 中用 // @arch-persist-whitelist ${field} 注释显式豁免。`
  );
  return { violations, fieldCount: fields.length, whitelisted };
}

/* ------------------------------ 基线文件 ------------------------------ */

function loadBaseline() {
  if (!existsSync(BASELINE_PATH)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  } catch (err) {
    throw new Error(`基线文件不是合法 JSON：${err.message}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('基线文件格式应为 { "src/xxx.ts": 行数 }');
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (
      typeof key !== 'string' ||
      !key.startsWith('src/') ||
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value <= 0
    ) {
      throw new Error(`基线文件条目非法：${JSON.stringify(key)}: ${JSON.stringify(value)}（应为正整数行数）`);
    }
  }
  return parsed;
}

function sortKeys(obj) {
  return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));
}

/**
 * 收紧/刷新基线：
 * - 已降到 ≤500 行或文件已删除的条目：移除；
 * - 存量条目：刷新为当前行数；其中变大的条目会作为「放宽」单独列出，
 *   必须在 PR 中说明原因（棘轮日常校验仍按「基线 + 10」拦截膨胀）；
 * - 新增 >500 行文件：纳入基线并显著提示（这是显式的「承认存量」动作，会在 git 历史中留痕）。
 */
function updateBaseline(files) {
  const prev = loadBaseline() ?? {};
  const byRel = new Map(files.map((f) => [f.rel, f]));
  const next = {};
  const admitted = [];
  const tightened = [];
  const loosened = [];

  for (const file of files) {
    if (file.lines <= MAX_FILE_LINES) continue;
    const prevValue = prev[file.rel];
    next[file.rel] = file.lines;
    if (prevValue === undefined) {
      admitted.push(`${file.rel}: ${file.lines} 行`);
    } else if (file.lines < prevValue) {
      tightened.push(`${file.rel}: ${prevValue} → ${file.lines} 行（收紧）`);
    } else if (file.lines > prevValue) {
      loosened.push(`${file.rel}: ${prevValue} → ${file.lines} 行（放宽 ${file.lines - prevValue} 行）`);
    }
  }

  const removed = Object.keys(prev).filter((rel) => {
    const file = byRel.get(rel);
    return !file || file.lines <= MAX_FILE_LINES;
  });

  writeFileSync(BASELINE_PATH, `${JSON.stringify(sortKeys(next), null, 2)}\n`, 'utf8');

  console.log(`已写入 ${toPosix(path.relative(ROOT_DIR, BASELINE_PATH))}：${Object.keys(next).length} 条基线`);
  if (admitted.length > 0) {
    console.log(`\n新纳入基线 ${admitted.length} 个超长文件（请确认这是有意为之，并在 PR 中说明）：`);
    for (const item of admitted) console.log(`  + ${item}`);
  }
  if (loosened.length > 0) {
    console.log(`\n放宽 ${loosened.length} 条基线（技术债增加，请在 PR 中说明原因）：`);
    for (const item of loosened) console.log(`  ↑ ${item}`);
  }
  if (tightened.length > 0) {
    console.log(`\n收紧 ${tightened.length} 条基线：`);
    for (const item of tightened) console.log(`  ↓ ${item}`);
  }
  if (removed.length > 0) {
    console.log(`\n移除 ${removed.length} 条失效/已达标基线：`);
    for (const item of removed) console.log(`  - ${item}`);
  }
  if (admitted.length === 0 && loosened.length === 0 && tightened.length === 0 && removed.length === 0) {
    console.log('基线无变化（存量超长文件未变动，且没有可清理的条目）。');
  }
}

/* ------------------------------ 校验模式 ------------------------------ */

function runChecks(files) {
  const violations = [];
  const hints = [];

  // 红线 1：单文件行数棘轮
  let baseline = null;
  try {
    baseline = loadBaseline();
  } catch (err) {
    violations.push(`基线文件无法解析：${err.message}。修复建议：删除损坏的 scripts/arch-baseline.json 后重新运行 --update-baseline。`);
  }

  if (baseline) {
    const fileByRel = new Map(files.map((f) => [f.rel, f]));
    for (const file of files) {
      const recorded = baseline[file.rel];
      if (file.lines > MAX_FILE_LINES) {
        if (recorded === undefined) {
          violations.push(
            `[行数棘轮] ${file.rel} 是新增超长文件（${file.lines} 行 > 上限 ${MAX_FILE_LINES} 行）。` +
              `修复建议：按职责拆分为更小的模块；若确属合理，请在评审后运行 node scripts/arch-guard.mjs --update-baseline 纳入基线。`
          );
        } else if (file.lines > recorded + RATCHET_TOLERANCE) {
          violations.push(
            `[行数棘轮] ${file.rel} 已膨胀到 ${file.lines} 行，超过基线上限 ${recorded + RATCHET_TOLERANCE} 行` +
              `（基线 ${recorded} + 容差 ${RATCHET_TOLERANCE}）。修复建议：把新增逻辑拆到独立文件，勿继续在原文件堆叠。`
          );
        }
      } else if (recorded !== undefined) {
        hints.push(
          `${file.rel} 已降至 ${file.lines} 行（≤${MAX_FILE_LINES}），可运行 node scripts/arch-guard.mjs --update-baseline 将其移出基线。`
        );
      }
    }
    for (const rel of Object.keys(baseline)) {
      if (!fileByRel.has(rel)) {
        hints.push(`基线条目 ${rel} 对应的文件已不存在，可运行 --update-baseline 清理。`);
      }
    }
  } else if (!violations.some((v) => v.startsWith('基线文件无法解析'))) {
    violations.push(
      '未找到行数基线 scripts/arch-baseline.json。修复建议：先运行 node scripts/arch-guard.mjs --update-baseline 生成基线后再校验。'
    );
  }

  // 红线 2：纯逻辑层反向依赖
  const layerResults = LAYER_RULES.map(checkLayerRule);
  for (const result of layerResults) violations.push(...result.violations);
  const exemptionsUsed = layerResults.flatMap((r) => r.exemptionsUsed);

  // 红线 3：PersistedState Schema 守门
  const schema = checkPersistedSchema();
  violations.push(...schema.violations);

  /* ------------------------------ 输出结果 ------------------------------ */
  const oversized = files.filter((f) => f.lines > MAX_FILE_LINES).length;

  if (violations.length > 0) {
    console.error('\n架构护栏校验失败：');
    for (const v of violations) console.error(`  ✗ ${v}`);
  }
  for (const h of hints) console.log(`  • ${h}`);
  if (exemptionsUsed.length > 0) {
    console.log('\n生效中的存量豁免（迁移完成后应删除）：');
    for (const e of exemptionsUsed) console.log(`  • ${e}`);
  }

  console.log(
    `\n统计：扫描 ${files.length} 个 src/**/*.ts(x) 文件；超 ${MAX_FILE_LINES} 行 ${oversized} 个` +
      `（基线 ${baseline ? Object.keys(baseline).length : 0} 条）；` +
      `Schema 字段 ${schema.fieldCount} 个（白名单 ${schema.whitelisted.length} 个）。`
  );

  if (violations.length > 0) {
    console.error(`\n✗ 共 ${violations.length} 项违规，请按上述修复建议处理后重试。`);
    process.exit(1);
  }
  console.log('✓ 架构护栏校验通过（行数棘轮 / 反向依赖 / Schema 守门）。');
}

/* -------------------------------- 入口 -------------------------------- */

function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--update-baseline')) {
    console.error('用法：node scripts/arch-guard.mjs [--update-baseline]');
    process.exit(2);
  }
  if (!existsSync(SRC_DIR)) {
    console.error(`✗ 找不到 src 目录：${toPosix(SRC_DIR)}`);
    process.exit(2);
  }
  const files = collectSrcFiles();
  if (args.includes('--update-baseline')) {
    updateBaseline(files);
    return;
  }
  runChecks(files);
}

try {
  main();
} catch (err) {
  console.error(`✗ 架构护栏运行失败：${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
}
