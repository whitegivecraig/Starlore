import type { ExtensionPermission, StarloreExtension } from '../types/index.ts';
import type { LintIssue } from './packLinter.ts';
import { detectExternalRefs } from './sandboxPolicy.ts';

/**
 * 沙箱扩展体检：只读静态扫描扩展 HTML 里的脚本，提前发现「放进沙箱一定会出问题」的写法。
 *
 * - 沙箱 iframe 没有 allow-modals：prompt / alert / confirm 会静默失效；
 * - Starlore.getVars() 等是同步接口，当 Promise 用（.then）会直接抛 TypeError；
 * - 沙箱 CSP 禁止外链脚本与网络请求（connect-src 'none'），CDN 引用基本加载不出来；
 * - 声明了没用到的写权限 = 超权，导入时应让用户看清；
 * - 体积过大的扩展拖慢侧栏加载与存档同步。
 */

/** 扩展 HTML 体积告警阈值（UTF-8 字节） */
export const EXTENSION_HTML_WARN_BYTES = 64 * 1024;

/** 同步返回值的接口：不能 .then / 不需要 await */
const SYNC_API = 'getVars|getVariables|getWorldState|getCast|getRoomInfo|getTheme';

/** 每个权限对应的桥接 API：源码里一次都没出现 = 声明得多余 */
const PERMISSION_APIS: Record<ExtensionPermission, string[]> = {
  'vars:read': ['getVars', 'getVariables', 'onVarsChange'],
  'vars:write': ['setVar', 'setVariable', 'updateVars'],
  'session:read': ['getSessionInfo', 'getWorldState', 'getCast', 'onTurnEnd'],
  'directive:send': ['sendDirective', 'triggerSlash'],
  'room:read': ['getRoomInfo', 'onRoomChange'],
};

/** 写类权限超权更危险 → warn；读类仅提示 */
const WRITE_PERMISSIONS: ExtensionPermission[] = ['vars:write', 'directive:send'];

const MODAL_RE = /(?<![\w$.])(?:window\s*\.\s*)?(prompt|alert|confirm)\s*\(/g;
const SYNC_THEN_RE = new RegExp(
  `(?:\\.\\s*(${SYNC_API})|(?<![\\w$.])(getVariables))\\s*\\(\\s*\\)\\s*\\.\\s*(?:then|catch|finally)\\b`,
  'g'
);
const SYNC_AWAIT_RE = new RegExp(`\\bawait\\s+(?:[\\w$]+\\s*\\.\\s*)+(${SYNC_API})\\s*\\(`, 'g');
const NETWORK_RE = /(?<![\w$.])(?:fetch\s*\(|new\s+(?:XMLHttpRequest|WebSocket|EventSource)\b)/g;
/** 动态取接口（Starlore[name] / Object.keys(Starlore)）：静态分析不可靠，跳过超权判断 */
const DYNAMIC_API_RE = /\bStarlore\s*\[|\bObject\s*\.\s*(?:keys|entries|values)\s*\(\s*(?:window\s*\.\s*)?Starlore\b/;

/** 抽出可执行代码：<script> 内联脚本 + on*= 事件属性；没有任何标签时把整段当脚本 */
function extractCode(html: string): string {
  const parts: string[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (m[2].trim()) parts.push(m[2]);
  }
  for (const m of html.matchAll(/\son[a-z]+\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    parts.push(m[1] ?? m[2] ?? '');
  }
  if (parts.length === 0 && !/<[a-z!]/i.test(html)) parts.push(html);
  return parts
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|\s)\/\/[^\n]*/g, '$1');
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

function countMatches(re: RegExp, text: string): RegExpMatchArray[] {
  return [...text.matchAll(re)].filter((m) => {
    // 排除「function confirm(」之类的自定义同名函数声明
    const before = text.slice(Math.max(0, (m.index ?? 0) - 12), m.index ?? 0);
    return !/function\s*$/.test(before);
  });
}

/** 单个扩展体检：返回按严重度大致由高到低排列的问题清单 */
export function lintExtension(ext: StarloreExtension): LintIssue[] {
  const issues: LintIssue[] = [];
  const html = typeof ext.html === 'string' ? ext.html : '';
  const name = `扩展「${ext.name || ext.id}」`;
  const add = (severity: LintIssue['severity'], message: string, suggestion: string) =>
    issues.push({ severity, targetType: 'extension', targetId: ext.id, message, suggestion });
  if (!html.trim()) {
    add('error', `${name}内容为空`, '补上扩展的 HTML / 脚本，或删除这个空扩展');
    return issues;
  }

  const code = extractCode(html);
  const declared = new Set<ExtensionPermission>(ext.permissions ?? []);

  // 1. 沙箱禁用的弹窗
  const modals = countMatches(MODAL_RE, code);
  if (modals.length > 0) {
    const fns = [...new Set(modals.map((m) => `${m[1]}()`))].join(' / ');
    add(
      'error',
      `${name}调用了沙箱禁用的 ${fns}（共 ${modals.length} 处）`,
      '沙箱 iframe 没有 allow-modals，这些调用会静默返回 null / 无反应；改用页面内联 <input> + 确认按钮或自绘提示条'
    );
  }

  // 2. 同步 API 误用
  for (const m of countMatches(SYNC_THEN_RE, code)) {
    const apiName = m[1] || m[2];
    const method = m[0].match(/(then|catch|finally)\s*$/)?.[1] ?? 'then';
    add(
      'error',
      `${name}把同步接口 ${apiName}() 当 Promise 用（.${method}）`,
      `${apiName}() 直接返回对象，写 const v = Starlore.${apiName}(); 即可，再 .then 会抛 TypeError 让整块扩展失效`
    );
  }
  for (const m of countMatches(SYNC_AWAIT_RE, code)) {
    add(
      'warn',
      `${name}对同步接口 ${m[1]}() 使用了 await`,
      `${m[1]}() 是同步方法，不需要 await；要监听变化请用 Starlore.onVarsChange(fn)`
    );
  }

  // 3. 外链 / CDN / 网络请求
  const refs = detectExternalRefs(html);
  if (refs.count > 0) {
    const hostText = refs.hosts.length ? `（${refs.hosts.slice(0, 4).join('、')}${refs.hosts.length > 4 ? ' 等' : ''}）` : '';
    const hasScript = /<script\b[^>]*\bsrc\s*=\s*["']?\s*(?:https?:)?\/\//i.test(html);
    add(
      hasScript ? 'error' : 'warn',
      `${name}引用了 ${refs.count} 处外部资源${hostText}${hasScript ? '，含外链脚本' : ''}`,
      hasScript
        ? '沙箱 CSP 只允许内联脚本，CDN 脚本一定加载失败；请把库代码内联进扩展，或改用原生 API'
        : '外部图片 / 字体 / 样式默认被拦截，需用户逐域名手动允许；建议改为 data: 内联，避免离线或域名失效时显示异常'
    );
  }
  const networkCalls = countMatches(NETWORK_RE, code);
  if (networkCalls.length > 0) {
    add(
      'warn',
      `${name}含 ${networkCalls.length} 处网络请求（fetch / XMLHttpRequest / WebSocket）`,
      "沙箱 connect-src 为 'none'，这些请求一律被拦截；数据请通过 Starlore 桥接读写"
    );
  }

  // 4. 权限：超权（声明了没用）与缺权（用了没声明）
  if (!DYNAMIC_API_RE.test(code)) {
    for (const perm of declared) {
      const apis = PERMISSION_APIS[perm];
      if (!apis) continue;
      const used = apis.some((api) => new RegExp(`\\b${api}\\b`).test(code));
      if (used) continue;
      const write = WRITE_PERMISSIONS.includes(perm);
      add(
        write ? 'warn' : 'info',
        `${name}声明了 ${perm} 权限，但源码里没有调用 ${apis.map((a) => `${a}()`).join(' / ')}`,
        write
          ? '超出实际需要的写权限会让导入用户白白承担风险；请从扩展权限里取消勾选，需要时再开'
          : '用不到的读权限可以取消勾选，保持最小授权'
      );
    }
  }
  for (const perm of WRITE_PERMISSIONS) {
    if (declared.has(perm)) continue;
    const used = PERMISSION_APIS[perm].find((api) =>
      new RegExp(`\\bStarlore\\s*\\.\\s*${api}\\s*\\(`).test(code)
    );
    if (used) {
      add(
        'warn',
        `${name}调用了 Starlore.${used}()，但未声明 ${perm} 权限`,
        `桥接会拒绝这次调用并返回 false；请在扩展权限里勾选 ${perm}`
      );
    }
  }

  // 5. 体积
  const bytes = utf8Bytes(html);
  if (bytes > EXTENSION_HTML_WARN_BYTES) {
    add(
      'warn',
      `${name}的 HTML 体积较大（${(bytes / 1024).toFixed(1)} KB，超过 ${EXTENSION_HTML_WARN_BYTES / 1024} KB）`,
      '内嵌的大段 base64 图片或重复库代码会拖慢侧栏加载与存档同步；建议压缩或拆分'
    );
  }

  return issues;
}

export function lintExtensions(extensions: StarloreExtension[]): LintIssue[] {
  return extensions.flatMap(lintExtension);
}
