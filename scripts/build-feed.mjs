#!/usr/bin/env node
/**
 * 无后端静态订阅源生成器 CLI（Feed v2）— 纯 Node.js ESM，零第三方依赖。
 *
 * 扫描指定目录下的 `*.starlorepack.json`，计算 SHA-256、字节体积与内容摘要，
 * 输出可直接托管在 GitHub Pages / Cloudflare Pages / Gitee 的 Feed v2 JSON。
 *
 * 用法：
 *   node scripts/build-feed.mjs --dir ./packs --out ./packs/feed.json \
 *     --base-url https://example.github.io/my-packs/ --name "我的模组源" --license MIT
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACK_SUFFIX = '.starlorepack.json';
const KNOWN_PRESETS = new Set(['local8g', 'igpuTimeout', 'cloudSaver', 'coc7e', 'dnd5e']);
const LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1']);

function asStr(v, fallback = '') {
  return typeof v === 'string' ? v.trim() : fallback;
}

function asStringArray(v) {
  if (!Array.isArray(v)) return [];
  const seen = new Set();
  const out = [];
  for (const item of v) {
    const s = asStr(item);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function slugifyId(name) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'pack'
  );
}

function validateBaseUrl(raw) {
  const trimmed = asStr(raw);
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`--base-url 不是合法的 URL：${trimmed}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('--base-url 不允许包含内嵌账号或密码');
  }
  if (parsed.protocol === 'https:') {
    return parsed.toString().replace(/\/+$/, '');
  }
  if (parsed.protocol === 'http:' && LOCAL_HTTP_HOSTS.has(parsed.hostname.toLowerCase())) {
    return parsed.toString().replace(/\/+$/, '');
  }
  throw new Error('--base-url 仅允许 https:// 或本机 http://localhost / http://127.0.0.1');
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walkPackFiles(rootDir, currentDir = rootDir) {
  const out = [];
  const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const abs = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkPackFiles(rootDir, abs));
    } else if (entry.isFile() && entry.name.endsWith(PACK_SUFFIX)) {
      out.push(abs);
    }
  }
  return out;
}

function hasPackContent(obj) {
  return (
    (Array.isArray(obj.characters) && obj.characters.length > 0) ||
    (Array.isArray(obj.worldbooks) && obj.worldbooks.length > 0) ||
    (Array.isArray(obj.textRules) && obj.textRules.length > 0) ||
    (Array.isArray(obj.extensions) && obj.extensions.length > 0) ||
    (Array.isArray(obj.promptBlocks) && obj.promptBlocks.length > 0) ||
    Boolean(obj.customTheme && typeof obj.customTheme === 'object' && !Array.isArray(obj.customTheme)) ||
    Boolean(obj.plot && typeof obj.plot === 'object' && !Array.isArray(obj.plot)) ||
    Boolean(asStr(obj.uiSkinId)) ||
    Boolean(asStr(obj.trpgPreset))
  );
}

function encodeRelPath(relPosix) {
  return relPosix.split('/').map(encodeURIComponent).join('/');
}

export function buildFeedFromDirectory(options = {}) {
  const dir = path.resolve(options.dir || '.');
  const feedName = asStr(options.name, 'Starlore 静态订阅源');
  const feedLicense = asStr(options.license, 'CC-BY-4.0');
  const description = asStr(options.description);
  const homepage = asStr(options.homepage);
  const defaultMinAppVersion = asStr(options.minAppVersion);
  const baseUrl = validateBaseUrl(options.baseUrl);
  const includeInline = Boolean(options.inline);
  const strict = Boolean(options.strict);
  const warnings = [];

  if (homepage) validateBaseUrl(homepage);

  const files = walkPackFiles(dir);
  const packs = [];

  for (const absPath of files) {
    const relPosix = toPosix(path.relative(dir, absPath));
    const buf = readFileSync(absPath);
    const stat = statSync(absPath);
    let parsed;
    try {
      parsed = JSON.parse(buf.toString('utf8'));
    } catch (err) {
      const msg = `跳过非合法 JSON 文件 ${relPosix}：${err instanceof Error ? err.message : String(err)}`;
      if (strict) throw new Error(msg);
      warnings.push(msg);
      continue;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const msg = `跳过非对象模组包 ${relPosix}`;
      if (strict) throw new Error(msg);
      warnings.push(msg);
      continue;
    }

    if (parsed.format !== undefined && parsed.format !== 'starlorepack') {
      const msg = `跳过非 starlorepack 格式文件 ${relPosix}（format=${String(parsed.format)}）`;
      if (strict) throw new Error(msg);
      warnings.push(msg);
      continue;
    }

    if (!hasPackContent(parsed)) {
      const msg = `跳过空模组包 ${relPosix}`;
      if (strict) throw new Error(msg);
      warnings.push(msg);
      continue;
    }

    const sha256 = createHash('sha256').update(buf).digest('hex');
    const fileStem = path.basename(absPath, PACK_SUFFIX);
    const id = asStr(parsed.id) || slugifyId(fileStem);
    const name = asStr(parsed.name) || fileStem;
    const version = asStr(parsed.version, '1.0.0');
    const deps = asStringArray(parsed.dependencies);
    const tags = asStringArray(parsed.tags);
    const presets = asStringArray(parsed.hardwarePresets).filter((p) => KNOWN_PRESETS.has(p));
    const minAppVersion = asStr(parsed.minAppVersion) || defaultMinAppVersion || undefined;
    const createdAtIso =
      typeof parsed.createdAt === 'number' && Number.isFinite(parsed.createdAt) && parsed.createdAt > 0
        ? new Date(parsed.createdAt).toISOString()
        : undefined;

    const summary = {
      characters: Array.isArray(parsed.characters) ? parsed.characters.length : 0,
      worldbooks: Array.isArray(parsed.worldbooks) ? parsed.worldbooks.length : 0,
      textRules: Array.isArray(parsed.textRules) ? parsed.textRules.length : 0,
      extensions: Array.isArray(parsed.extensions) ? parsed.extensions.length : 0,
      promptBlocks: Array.isArray(parsed.promptBlocks) ? parsed.promptBlocks.length : 0,
      ...(parsed.customTheme && typeof parsed.customTheme === 'object' ? { hasCustomTheme: true } : {}),
      ...(parsed.plot && typeof parsed.plot === 'object' ? { hasPlot: true } : {}),
    };

    const downloadUrl = baseUrl ? `${baseUrl}/${encodeRelPath(relPosix)}` : `./${encodeRelPath(relPosix)}`;
    const entry = {
      id,
      name,
      version,
      description: asStr(parsed.description),
      ...(asStr(parsed.author) ? { author: asStr(parsed.author) } : {}),
      license: asStr(parsed.license, feedLicense),
      tags,
      ...(minAppVersion ? { minAppVersion } : {}),
      ...(deps.length > 0 ? { dependencies: deps } : {}),
      sizeBytes: buf.byteLength,
      sha256,
      downloadUrl,
      summary,
      updatedAt: stat.mtime.toISOString() || createdAtIso,
      ...(presets.length > 0 ? { hardwarePresets: presets } : {}),
      ...(includeInline ? { pack: parsed } : {}),
    };
    packs.push(entry);
  }

  const feed = {
    schemaVersion: 2,
    name: feedName,
    license: feedLicense,
    ...(description ? { description } : {}),
    ...(homepage ? { homepage } : {}),
    generatedAt: new Date().toISOString(),
    items: [],
    packs,
  };

  return { feed, warnings, scannedCount: files.length };
}

function parseCliArgs(argv) {
  const opts = { stdout: false, inline: false, strict: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`参数 ${arg} 缺少取值`);
      return argv[i];
    };
    switch (arg) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '--dir':
        opts.dir = next();
        break;
      case '--out':
        opts.out = next();
        break;
      case '--base-url':
        opts.baseUrl = next();
        break;
      case '--name':
        opts.name = next();
        break;
      case '--license':
        opts.license = next();
        break;
      case '--description':
        opts.description = next();
        break;
      case '--homepage':
        opts.homepage = next();
        break;
      case '--min-app-version':
        opts.minAppVersion = next();
        break;
      case '--inline':
        opts.inline = true;
        break;
      case '--strict':
        opts.strict = true;
        break;
      case '--stdout':
        opts.stdout = true;
        break;
      default:
        if (!arg.startsWith('-') && !opts.dir) opts.dir = arg;
        else throw new Error(`未知参数：${arg}`);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`用法：node scripts/build-feed.mjs [选项]

选项：
  --dir <目录>              扫描 *.starlorepack.json 的目录（默认当前目录）
  --out <文件>              输出 JSON 文件路径（默认 <dir>/feed.json）
  --base-url <URL>          静态托管 HTTPS 前缀（如 https://user.github.io/packs/）
  --name <名称>             订阅源名称
  --license <协议>          默认授权协议（默认 CC-BY-4.0）
  --description <简介>      订阅源简介
  --homepage <URL>          主页地址（须为 HTTPS）
  --min-app-version <版本>  模组包默认最低应用版本
  --inline                  同时内联包正文（默认仅输出 downloadUrl + sha256）
  --strict                  遇到非法文件时失败退出
  --stdout                  直接输出到标准输出而不写文件
  -h, --help                显示帮助`);
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  const { feed, warnings, scannedCount } = buildFeedFromDirectory(opts);
  for (const w of warnings) console.error(`[build-feed] 警告：${w}`);
  const json = `${JSON.stringify(feed, null, 2)}\n`;
  if (opts.stdout) {
    process.stdout.write(json);
    return;
  }
  const outPath = path.resolve(opts.out || path.join(opts.dir || '.', 'feed.json'));
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, json, 'utf8');
  console.log(
    `[build-feed] 已扫描 ${scannedCount} 个文件，输出 ${feed.packs.length} 个模组包 → ${outPath}`
  );
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    main();
  } catch (err) {
    console.error(`[build-feed] 失败：${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
