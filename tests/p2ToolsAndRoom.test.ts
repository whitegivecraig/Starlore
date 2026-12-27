import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createToolHookRegistry,
  createWebhookBridge,
  invokeToolHook,
  isAllowedWebhookUrl,
  listToolHooks,
  pickAuthorizedWebhookFields,
  registerToolHook,
  toolHookRegistry,
  unregisterToolHook,
  type ToolHook,
} from '../src/utils/toolHooks.ts';
import {
  createRoomSnapshot,
  getEventsAfterCursor,
  getLatestEventCursor,
  getRoomEventCursor,
  normalizePackHint,
  normalizeRoomSnapshot,
  refreshRoomSnapshot,
  type RoomEvent,
} from '../src/utils/roomProtocol.ts';
import {
  AMBIENT_KINDS,
  AMBIENT_SOURCE_OVERRIDES,
  resetAmbientSourceOverrides,
  resolveAmbientSourceUrl,
  setAmbientSourceOverride,
} from '../src/utils/bgmPlayer.ts';

/* ── ToolHook 注册表与隔离 ─────────────────────────────────────────── */

test('toolHooks: 默认空注册表，注册 / 列表 / 注销与重复覆盖安全', async () => {
  toolHookRegistry.clear();
  assert.deepEqual(listToolHooks(), []);

  const hookA: ToolHook = {
    name: 'dice.roll',
    description: '掷骰工具',
    inputSchema: { type: 'object', properties: { sides: { type: 'number' } } },
    invoke: (args) => ({ total: Number(args.sides || 6) }),
  };
  const offA = registerToolHook(hookA);
  assert.equal(listToolHooks().length, 1);
  assert.equal(listToolHooks()[0].name, 'dice.roll');

  const ok = await invokeToolHook('dice.roll', { sides: 20 });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.data, { total: 20 });

  // 同名覆盖后，旧注销函数不应误删新注册
  registerToolHook({ ...hookA, invoke: () => ({ total: 99 }) });
  offA();
  assert.equal(listToolHooks().length, 1);
  const replaced = await invokeToolHook('dice.roll', {});
  assert.equal(replaced.ok, true);
  if (replaced.ok) assert.deepEqual(replaced.data, { total: 99 });

  assert.equal(unregisterToolHook('dice.roll'), true);
  assert.equal(unregisterToolHook('dice.roll'), false);
  assert.deepEqual(listToolHooks(), []);
});

test('toolHooks: 参数校验 / 不存在 / 同步与异步异常隔离 / 超时隔离', async () => {
  const reg = createToolHookRegistry();

  const missing = await reg.invoke('nonexistent', {});
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.code, 'NOT_FOUND');

  reg.register({
    name: 'sync.throw',
    description: '同步抛错',
    inputSchema: { type: 'object' },
    invoke: () => {
      throw new Error('boom-sync');
    },
  });
  const syncRes = await reg.invoke('sync.throw', {});
  assert.equal(syncRes.ok, false);
  if (!syncRes.ok) {
    assert.equal(syncRes.code, 'THROW');
    assert.match(syncRes.error, /boom-sync/);
  }

  reg.register({
    name: 'async.reject',
    description: '异步拒绝',
    inputSchema: { type: 'object' },
    invoke: async () => {
      await Promise.resolve();
      throw new Error('boom-async');
    },
  });
  const asyncRes = await reg.invoke('async.reject', {});
  assert.equal(asyncRes.ok, false);
  if (!asyncRes.ok) {
    assert.equal(asyncRes.code, 'THROW');
    assert.match(asyncRes.error, /boom-async/);
  }

  const badArgs = await reg.invoke('sync.throw', 'bad' as unknown as Record<string, unknown>);
  assert.equal(badArgs.ok, false);
  if (!badArgs.ok) assert.equal(badArgs.code, 'INVALID_ARGS');

  let aborted = false;
  reg.register({
    name: 'slow.tool',
    description: '超时测试',
    inputSchema: { type: 'object' },
    timeoutMs: 30,
    invoke: (_args, ctx) =>
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve('late'), 500);
        ctx.signal?.addEventListener(
          'abort',
          () => {
            aborted = true;
            clearTimeout(timer);
          },
          { once: true }
        );
      }),
  });
  const timeoutRes = await reg.invoke('slow.tool', {});
  assert.equal(timeoutRes.ok, false);
  if (!timeoutRes.ok) assert.equal(timeoutRes.code, 'TIMEOUT');
  assert.equal(aborted, true);
});

/* ── Webhook / MCP-lite 桥接安全边界 ──────────────────────────────── */

test('webhookBridge: URL 安全校验（仅允许 HTTPS 或 loopback，禁止凭证）', () => {
  assert.equal(isAllowedWebhookUrl('https://tools.example.com/mcp'), true);
  assert.equal(isAllowedWebhookUrl('http://localhost:3000/hook'), true);
  assert.equal(isAllowedWebhookUrl('http://127.0.0.1:8787/hook'), true);
  assert.equal(isAllowedWebhookUrl('http://[::1]:8787/hook'), true);

  assert.equal(isAllowedWebhookUrl('http://example.com/hook'), false);
  assert.equal(isAllowedWebhookUrl('http://192.168.1.10:8080/hook'), false);
  assert.equal(isAllowedWebhookUrl('https://user:pass@tools.example.com/mcp'), false);
  assert.equal(isAllowedWebhookUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedWebhookUrl('file:///etc/passwd'), false);
  assert.equal(isAllowedWebhookUrl('not-a-url'), false);

  assert.throws(() =>
    createWebhookBridge({
      name: 'bad.webhook',
      endpoint: 'http://evil.example.com/hook',
      enabled: true,
    })
  );
});

test('webhookBridge: 默认关闭且禁止默认附带 API Key 或全量存档', async () => {
  let fetchCalls = 0;
  const mockFetch = (async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;

  const disabledBridge = createWebhookBridge({
    name: 'ext.search',
    endpoint: 'https://tools.example.com/search',
    fetchImpl: mockFetch,
  });
  assert.equal(disabledBridge.enabled, false);
  const disabledRes = await disabledBridge.call({ query: 'starlore' });
  assert.equal(disabledRes.ok, false);
  assert.equal(disabledRes.code, 'DISABLED');
  assert.equal(fetchCalls, 0);

  let capturedHeaders: Record<string, string> = {};
  let capturedBody: Record<string, unknown> = {};
  const capturingFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    fetchCalls += 1;
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return new Response(JSON.stringify({ hit: 1 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;

  const bridge = createWebhookBridge({
    name: 'ext.lookup',
    endpoint: 'http://127.0.0.1:4321/mcp',
    enabled: true,
    allowedFields: ['query', 'apiKey', 'fullSave', 'nested'],
    headers: {
      Authorization: 'Bearer should-be-stripped',
      'X-API-Key': 'secret-key',
      'X-Custom': 'allowed',
    },
    fetchImpl: capturingFetch,
  });

  const res = await bridge.call(
    {
      query: '雾都夜行',
      apiKey: 'sk-should-drop',
      fullSave: { sessions: [] },
      extraSecret: 'not-authorized',
      nested: { label: 'ok', token: 'drop-me', password: 'drop' },
    },
    { sessionId: 'sess-1' }
  );
  assert.equal(res.ok, true);
  assert.deepEqual(res.data, { hit: 1 });
  assert.equal(fetchCalls, 1);

  assert.equal(capturedHeaders.Authorization, undefined);
  assert.equal(capturedHeaders['X-API-Key'], undefined);
  assert.equal(capturedHeaders['X-Custom'], 'allowed');
  assert.deepEqual(capturedBody, {
    tool: 'ext.lookup',
    args: {
      query: '雾都夜行',
      nested: { label: 'ok' },
    },
    sessionId: 'sess-1',
  });

  // 单独校验 pickAuthorizedWebhookFields 过滤行为
  const picked = pickAuthorizedWebhookFields(
    { query: 'a', ignored: 'b', secret: 'c', okObj: { x: 1, apiKey: 'k' } },
    ['query', 'secret', 'okObj', '__proto__']
  );
  assert.deepEqual(picked, { query: 'a', okObj: { x: 1 } });

  // 通过 asToolHook 接入 ToolHookRegistry
  const reg = createToolHookRegistry();
  reg.register(bridge.asToolHook());
  const hookRes = await reg.invoke('ext.lookup', { query: 'hook-mode', extra: 'drop' });
  assert.equal(hookRes.ok, true);
  assert.deepEqual(capturedBody.args, { query: 'hook-mode' });
});

/* ── roomProtocol 游标增量拉取与 packHint ─────────────────────────── */

test('roomProtocol: getEventsAfterCursor 支持空游标 / 字符串游标 / 裁剪回退 / 时间戳游标', () => {
  const events: RoomEvent[] = [
    { kind: 'turnEnd', turn: 1, messageId: 'm1', sessionId: 's1', content: '开场', at: 100 },
    { kind: 'worldPatch', location: '酒馆', at: 200 },
    { kind: 'directive', directiveId: 'd1', authorPeerId: 'p1', authorName: '甲', text: '推门', at: 300 },
    { kind: 'roll', rollId: 'r1', peerId: 'p1', authorName: '甲', expression: '1d20', total: 15, summaryText: '15', at: 400 },
    { kind: 'beat', beat: 'conflict', at: 500 },
  ];

  // 空游标返回全量浅拷贝
  const all = getEventsAfterCursor(events, null);
  assert.equal(all.length, 5);
  assert.notEqual(all, events);

  // 字符串游标增量拉取
  const cursor1 = getRoomEventCursor(events[1]);
  const after1 = getEventsAfterCursor(events, cursor1);
  assert.deepEqual(
    after1.map((e) => e.kind),
    ['directive', 'roll', 'beat']
  );

  // 最新游标之后为空
  const latest = getLatestEventCursor(events);
  assert.ok(latest);
  assert.deepEqual(getEventsAfterCursor(events, latest), []);

  // 未命中游标（队列裁剪后）安全回退全量
  assert.equal(getEventsAfterCursor(events, 'turnEnd:evicted').length, 5);

  // 数字游标按时间戳 at > cursor 过滤
  assert.deepEqual(
    getEventsAfterCursor(events, 250).map((e) => e.at),
    [300, 400, 500]
  );
  assert.equal(getLatestEventCursor([]), null);
});

test('roomProtocol: packHint 轻量字段校验与重载荷丢弃', () => {
  const validHash = 'a'.repeat(64);
  assert.deepEqual(
    normalizePackHint({
      id: '  pack-1  ',
      sha256: validHash.toUpperCase(),
      name: '  雾都夜行  ',
      // 重载荷字段应被丢弃，防止撑爆免费 KV 12MB 配额
      mediaPool: { huge: 'x'.repeat(100) },
      characters: [{ id: 'c1' }],
      data: 'blob',
    }),
    { id: 'pack-1', sha256: validHash, name: '雾都夜行' }
  );

  // 非法 sha256 丢弃但保留 id/name
  assert.deepEqual(normalizePackHint({ id: 'pack-2', sha256: 'not-a-hash', name: '模组' }), {
    id: 'pack-2',
    name: '模组',
  });
  // 缺少 id 返回 undefined
  assert.equal(normalizePackHint({ sha256: validHash, name: '无ID' }), undefined);
  assert.equal(normalizePackHint({ id: '   ' }), undefined);

  const snap = createRoomSnapshot({
    roomId: 'ABCD2345',
    hostPeerId: 'host',
    activeSessionId: 's1',
    now: 1000,
  });
  const withHint = refreshRoomSnapshot(snap, {
    packHint: { id: 'pack-1', sha256: validHash, name: '雾都' },
    now: 2000,
  });
  assert.equal(withHint.seq, snap.seq + 1);
  assert.deepEqual(withHint.packHint, { id: 'pack-1', sha256: validHash, name: '雾都' });

  // 等值 packHint 不推进 seq
  const sameHint = refreshRoomSnapshot(withHint, {
    packHint: { id: 'pack-1', sha256: validHash, name: '雾都' },
    now: 3000,
  });
  assert.equal(sameHint, withHint);

  // normalizeRoomSnapshot 透传合法 packHint 并剥离额外大字段
  const normalized = normalizeRoomSnapshot({
    ...withHint,
    packHint: { ...withHint.packHint, mediaPool: { a: 'data:image/png;base64,xxx' } },
  });
  assert.ok(normalized);
  assert.deepEqual(normalized!.packHint, { id: 'pack-1', sha256: validHash, name: '雾都' });

  // 清空 packHint
  const cleared = refreshRoomSnapshot(withHint, { packHint: undefined, now: 4000 });
  assert.equal(cleared.packHint, undefined);
  assert.equal(cleared.seq, withHint.seq + 1);
});

/* ── bgmPlayer 离线环境音覆盖与还原 ───────────────────────────────── */

test('bgmPlayer: 环境音覆盖、协议校验与还原默认源', () => {
  resetAmbientSourceOverrides();
  const defaults = Object.fromEntries(AMBIENT_KINDS.map((k) => [k, resolveAmbientSourceUrl(k)]));
  for (const kind of AMBIENT_KINDS) {
    assert.ok(defaults[kind].startsWith('https://'));
  }

  // 支持 data:audio / blob / https / 相对路径覆盖
  assert.equal(
    setAmbientSourceOverride('rain', 'data:audio/wav;base64,UklGRg=='),
    'data:audio/wav;base64,UklGRg=='
  );
  assert.equal(AMBIENT_SOURCE_OVERRIDES.rain, 'data:audio/wav;base64,UklGRg==');
  assert.equal(resolveAmbientSourceUrl('rain'), 'data:audio/wav;base64,UklGRg==');

  setAmbientSourceOverride('fire', 'blob:https://app.local/1234-5678');
  assert.equal(resolveAmbientSourceUrl('fire'), 'blob:https://app.local/1234-5678');

  setAmbientSourceOverride('wind', './audio/wind.ogg');
  assert.equal(resolveAmbientSourceUrl('wind'), './audio/wind.ogg');

  setAmbientSourceOverride('tavern', 'https://cdn.example.com/tavern.mp3');
  assert.equal(resolveAmbientSourceUrl('tavern'), 'https://cdn.example.com/tavern.mp3');

  // 拒绝不安全协议
  assert.throws(() => setAmbientSourceOverride('rain', 'javascript:alert(1)'));
  assert.throws(() => setAmbientSourceOverride('rain', 'data:text/html,<script>1</script>'));

  // 传 null 还原单个默认源
  assert.equal(setAmbientSourceOverride('rain', null), null);
  assert.equal(AMBIENT_SOURCE_OVERRIDES.rain, undefined);
  assert.equal(resolveAmbientSourceUrl('rain'), defaults.rain);

  // resetAmbientSourceOverrides 还原全部默认源
  resetAmbientSourceOverrides();
  for (const kind of AMBIENT_KINDS) {
    assert.equal(resolveAmbientSourceUrl(kind), defaults[kind]);
    assert.equal(AMBIENT_SOURCE_OVERRIDES[kind], undefined);
  }
});
