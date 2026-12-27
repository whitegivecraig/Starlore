import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  BRIDGE_API_SPEC,
  buildBridgeScript,
  buildSandboxDocument,
  buildStageErrorScript,
  describeBridgeError,
  describeStageFailure,
  interpretFrameMessage,
  renderBridgeApiPrompt,
  sanitizeErrorReport,
  sanitizeSingleVar,
  sanitizeVarPatch,
  type BridgePerms,
} from '../src/utils/sandboxBridge.ts';
import {
  buildStageCsp,
  buildStageCspMeta,
  SANDBOX_CSP_STRICT,
  STAGE_CDN_HOSTS,
  STAGE_CSP,
} from '../src/utils/sandboxPolicy.ts';

const ALL_PERMS: BridgePerms = {
  varsRead: true,
  varsWrite: true,
  sessionRead: true,
  directiveSend: true,
  roomRead: true,
};

const NO_PERMS: BridgePerms = {
  varsRead: false,
  varsWrite: false,
  sessionRead: false,
  directiveSend: false,
  roomRead: false,
};

function stripScriptTags(htmlScript: string): string {
  return htmlScript.replace(/^\s*<script[^>]*>/i, '').replace(/<\/script>\s*$/i, '');
}

test('sandboxBridge: sanitizeSingleVar 拒绝原型污染键与 NaN/Infinity', () => {
  assert.deepEqual(sanitizeSingleVar('hp', 100), { key: 'hp', value: 100 });
  assert.deepEqual(sanitizeSingleVar('mood', '开心'), { key: 'mood', value: '开心' });
  assert.equal(sanitizeSingleVar('', 'x'), null);
  assert.equal(sanitizeSingleVar(123, 'x'), null);
  assert.equal(sanitizeSingleVar('__proto__', 'polluted'), null);
  assert.equal(sanitizeSingleVar('constructor', 'polluted'), null);
  assert.equal(sanitizeSingleVar('prototype', 'polluted'), null);
  assert.equal(sanitizeSingleVar('score', Number.NaN), null);
  assert.equal(sanitizeSingleVar('score', Number.POSITIVE_INFINITY), null);
  assert.equal(sanitizeSingleVar('score', Number.NEGATIVE_INFINITY), null);
  assert.equal(sanitizeSingleVar('flag', true), null);
  assert.equal(sanitizeSingleVar('obj', { a: 1 }), null);
});

test('sandboxBridge: sanitizeVarPatch 过滤非法字段并在全非法时返回 null', () => {
  const dirty = JSON.parse('{"ok":1,"__proto__":"bad","constructor":"bad","prototype":"bad"}');
  dirty.nanVal = Number.NaN;
  dirty.infVal = Number.POSITIVE_INFINITY;
  dirty.negInf = Number.NEGATIVE_INFINITY;
  dirty.str = 'hi';
  dirty.nested = { a: 1 };

  const clean = sanitizeVarPatch(dirty);
  assert.deepEqual(clean, { ok: 1, str: 'hi' });
  assert.equal(Object.prototype.hasOwnProperty.call(clean, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(clean, 'prototype'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(clean, '__proto__'), false);

  assert.equal(sanitizeVarPatch(null), null);
  assert.equal(sanitizeVarPatch(['a', 'b']), null);
  assert.equal(sanitizeVarPatch({ bad: Number.NaN, inf: Number.POSITIVE_INFINITY }), null);
  assert.equal(sanitizeVarPatch(JSON.parse('{"__proto__":"x","constructor":1}')), null);
});

test('sandboxBridge: interpretFrameMessage 校验 frameId、权限及 starlore-var-set 安全边界', () => {
  // frameId 不匹配一律忽略
  assert.equal(
    interpretFrameMessage({ type: 'starlore-var-set', id: 'other', key: 'hp', value: 1 }, 'f1', ALL_PERMS),
    null
  );
  // 缺少权限被拦截
  assert.equal(
    interpretFrameMessage({ type: 'starlore-var-set', id: 'f1', key: 'hp', value: 1 }, 'f1', NO_PERMS),
    null
  );
  assert.equal(
    interpretFrameMessage({ type: 'starlore-vars-patch', id: 'f1', patch: { hp: 1 } }, 'f1', NO_PERMS),
    null
  );
  assert.equal(
    interpretFrameMessage({ type: 'starlore-directive-send', id: 'f1', text: 'hi' }, 'f1', NO_PERMS),
    null
  );
  // starlore-var-set 修复：拒绝原型污染键与 NaN/Infinity
  for (const badKey of ['__proto__', 'constructor', 'prototype']) {
    assert.equal(
      interpretFrameMessage({ type: 'starlore-var-set', id: 'f1', key: badKey, value: 'x' }, 'f1', ALL_PERMS),
      null
    );
  }
  for (const badVal of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(
      interpretFrameMessage({ type: 'starlore-var-set', id: 'f1', key: 'hp', value: badVal }, 'f1', ALL_PERMS),
      null
    );
  }
  assert.deepEqual(
    interpretFrameMessage({ type: 'starlore-var-set', id: 'f1', key: 'hp', value: 42 }, 'f1', ALL_PERMS),
    { kind: 'vars-write', patch: { hp: 42 } }
  );
  // 高度夹紧
  assert.deepEqual(
    interpretFrameMessage({ type: 'starlore-frame-height', id: 'f1', height: 10 }, 'f1', NO_PERMS),
    { kind: 'height', height: 36 }
  );
  assert.deepEqual(
    interpretFrameMessage({ type: 'starlore-frame-height', id: 'f1', height: 99999 }, 'f1', NO_PERMS),
    { kind: 'height', height: 2000 }
  );
  assert.equal(
    interpretFrameMessage({ type: 'starlore-frame-height', id: 'f1', height: Number.NaN }, 'f1', NO_PERMS),
    null
  );
});

test('sandboxBridge: starlore-error 清洗、格式化与脚本语法有效', () => {
  const cleaned = sanitizeErrorReport({
    kind: 'error',
    message: 'Uncaught\n\u0000 ReferenceError: x is not defined   ',
    line: 12.9,
    column: 4,
  });
  assert.deepEqual(cleaned, {
    kind: 'error',
    message: 'Uncaught ReferenceError: x is not defined',
    line: 12,
    column: 4,
  });
  assert.match(describeBridgeError(cleaned!), /脚本错误：Uncaught ReferenceError.*第 12:4 行/);

  assert.equal(sanitizeErrorReport({ kind: 'error', message: '   ' }), null);
  assert.equal(sanitizeErrorReport(null), null);

  const cspErr = sanitizeErrorReport({ kind: 'csp', message: '被安全策略拦截：https://evil.test' });
  assert.ok(cspErr);
  assert.match(describeStageFailure(cspErr), /安全策略/);

  const action = interpretFrameMessage(
    { type: 'starlore-error', id: 'f1', kind: 'rejection', message: 'boom', line: 3, column: 7 },
    'f1',
    NO_PERMS
  );
  assert.deepEqual(action, {
    kind: 'error',
    error: { kind: 'rejection', message: 'boom', line: 3, column: 7 },
  });

  // 确保生成的 bridge 与 stage 错误脚本均可解析为合法 JS 且含节流与监听逻辑
  const bridge = buildBridgeScript('f1', ALL_PERMS, 'dark');
  assert.doesNotThrow(() => new Function(stripScriptTags(bridge)));
  assert.match(bridge, /starlore-error/);
  assert.match(bridge, /unhandledrejection/);
  assert.match(bridge, /errN >= 20/);

  const stageScript = buildStageErrorScript('s1');
  assert.doesNotThrow(() => new Function(stripScriptTags(stageScript)));
  assert.match(stageScript, /securitypolicyviolation/);
  assert.match(stageScript, /starlore-error/);
});

test('sandboxBridge: BRIDGE_API_SPEC 与脚本实现、扩展生成器提示词同源对齐', () => {
  const bridge = buildBridgeScript('f1', ALL_PERMS, 'light');
  const prompt = renderBridgeApiPrompt();
  assert.ok(BRIDGE_API_SPEC.length >= 10);

  for (const entry of BRIDGE_API_SPEC) {
    assert.ok(
      bridge.includes(`${entry.name}: function`),
      `buildBridgeScript 缺少 BRIDGE_API_SPEC 中的方法：${entry.name}`
    );
    if (!entry.alias) {
      assert.ok(
        prompt.includes(`window.Starlore.${entry.signature}`),
        `renderBridgeApiPrompt 缺少非别名方法：${entry.name}`
      );
    }
  }

  const extGenSrc = readFileSync(new URL('../src/utils/extensionGenerator.ts', import.meta.url), 'utf8');
  assert.match(extGenSrc, /renderBridgeApiPrompt\(\)/);

  const manualSrc = readFileSync(new URL('../src/data/manualKnowledge.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(manualSrc, /扩展跑在沙盒 iframe 里，通过 stageBridge 与主程序通信/);
});

test('sandboxBridge: buildSandboxDocument 正确包裹片段与完整 HTML', () => {
  const bridge = buildBridgeScript('f1', ALL_PERMS, 'dark');
  const tokens = { theme: 'dark' as const, fg: '#eee', muted: '#aaa', border: '#333', surface: '#111' };
  const fragDoc = buildSandboxDocument({ html: '<div>hi</div>', csp: SANDBOX_CSP_STRICT, bridge, tokens });
  assert.match(fragDoc, /<meta http-equiv="Content-Security-Policy"/);
  assert.match(fragDoc, /<div>hi<\/div>/);
  assert.match(fragDoc, /window\.Starlore = api/);

  // 完整 HTML 内包含 $& 等特殊字符时 replace 回调不会误展开
  const fullDoc = buildSandboxDocument({
    html: '<html><head></head><body><p>ok</p></body></html>',
    csp: SANDBOX_CSP_STRICT,
    bridge: '<script>var s="$&";</script>',
    tokens,
  });
  assert.match(fullDoc, /<head><meta http-equiv="Content-Security-Policy"/);
  assert.ok(fullDoc.includes('<script>var s="$&";</script></body>'));
});

test('sandboxPolicy: STAGE_CSP 白名单放行常用 CDN 与本地 asset/blob/data，阻断外发与 iframe', () => {
  assert.equal(STAGE_CSP, buildStageCsp());
  assert.match(STAGE_CSP, /default-src 'none'/);
  assert.match(STAGE_CSP, /frame-src 'none'/);
  assert.match(STAGE_CSP, /form-action 'none'/);
  assert.match(STAGE_CSP, /base-uri 'none'/);
  assert.match(STAGE_CSP, /img-src[^;]*data: blob: http:\/\/asset\.localhost https:\/\/asset\.localhost asset:/);
  assert.match(STAGE_CSP, /connect-src[^;]*http:\/\/asset\.localhost https:\/\/asset\.localhost asset:/);

  // 确保 stageBridge.ts 实际引用的每个 CDN 都在 STAGE_CDN_HOSTS 中
  const stageBridgeSrc = readFileSync(new URL('../src/utils/stageBridge.ts', import.meta.url), 'utf8');
  const cdnMatches = stageBridgeSrc.match(/https:\/\/[a-z0-9.-]+/gi) ?? [];
  assert.ok(cdnMatches.length >= 2);
  for (const origin of new Set(cdnMatches)) {
    assert.ok(STAGE_CDN_HOSTS.includes(origin), `STAGE_CDN_HOSTS 缺少 stageBridge.ts 引用的 CDN：${origin}`);
    assert.ok(STAGE_CSP.includes(origin), `STAGE_CSP 缺少 CDN：${origin}`);
  }

  // connect-src 不能放行任意第三方 https: / http: / *
  const connectDir = STAGE_CSP.match(/connect-src ([^;]+)/)?.[1] ?? '';
  assert.ok(connectDir.length > 0);
  assert.ok(!/(^|\s)(https:|http:|\*)(\s|$)/.test(connectDir), `connect-src 不得放行任意第三方：${connectDir}`);

  // 传入模型 URL 时仅额外放行该单一源
  const withModel = buildStageCsp('https://models.example.com/char/a.vrm');
  assert.match(withModel, /connect-src[^;]*https:\/\/models\.example\.com/);
  assert.match(withModel, /img-src[^;]*https:\/\/models\.example\.com/);
  assert.ok(!withModel.includes('evil.example'));

  // 非 http/https URL 不注入额外源
  assert.equal(buildStageCsp('javascript:alert(1)'), STAGE_CSP);
  assert.equal(buildStageCsp('not a url'), STAGE_CSP);
  assert.equal(buildStageCsp('http://asset.localhost/C:/m.vrm'), STAGE_CSP);

  const meta = buildStageCspMeta('https://models.example.com/a.vrm');
  assert.ok(meta.startsWith('<meta http-equiv="Content-Security-Policy" content="'));
  assert.ok(meta.includes('https://models.example.com'));
  assert.ok(meta.endsWith('">'));
});
