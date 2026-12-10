import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG, DEFAULT_MEDIA_CONFIG, PRESET_PERSONAS } from '../src/data/presets.ts';
import type { PersistedState } from '../src/store/useAppStore.ts';
import type { Character, ChatMessage, ChatSession, Worldbook } from '../src/types/index.ts';
import {
  buildSyncBundle,
  clearSyncBaseline,
  decodeOfflineSyncCode,
  encodeOfflineSyncCode,
  encryptAndPackPayload,
  isSyncDeltaPayload,
  loadSyncBaseline,
  mergePersistedState,
  parseSyncPayload,
  saveSyncBaseline,
  syncBaselineStorageKey,
  unpackAndDecryptPayload,
} from '../src/utils/syncBundle.ts';
import { applySyncDelta, buildSyncManifest, computeSyncDelta } from '../src/utils/syncDelta.ts';
import { extractSyncToken, parseCloudSyncCode } from '../src/utils/syncClient.ts';
import { buildSyncShareUrl, extractSyncCodeFromUrl } from '../src/utils/syncUrl.ts';
import { buildAffectionHistory } from '../src/utils/affectionHistory.ts';
import { affectionTier, clampAffection, inferInitialAffection, readCharacterAffection } from '../src/utils/affection.ts';
import {
  deleteApiProfile,
  ensureApiProfiles,
  mirrorActiveProfile,
  renameApiProfile,
  saveApiProfile,
  switchApiProfile,
} from '../src/utils/apiProfiles.ts';
import type { ApiConfig } from '../src/types/index.ts';

// ── localStorage 垫片：基准持久化需要真实存取 ────────────────────────────────
class MemoryStorage {
  private map = new Map<string, string>();
  failWrites = false;
  get length(): number {
    return this.map.size;
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error('QuotaExceededError');
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
}

const storage = new MemoryStorage();
Object.defineProperty(globalThis, 'localStorage', {
  value: storage,
  configurable: true,
  writable: true,
});

/** 模拟 http 个人站：crypto 存在但没有 subtle（v0.3.10 修复过的崩溃场景） */
async function withoutSubtle<T>(fn: () => Promise<T>): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const getRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues } });
  try {
    return await fn();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
    else delete (globalThis as { crypto?: Crypto }).crypto;
  }
}

const RELAY = 'https://relay.example.dev';

const character: Character = {
  id: 'c-boundary',
  name: '边界角色',
  personality: '冷静',
  scenario: '星港',
  speakingStyle: '简短',
  firstMessage: '你好',
};

const worldbook: Worldbook = {
  id: 'wb-boundary',
  name: '边界世界书',
  globalLore: '总纲',
  entries: [
    { id: 'e1', title: '星港', keywords: ['星港'], content: '近地轨道港口。', enabled: true, alwaysActive: false },
  ],
};

function makeSession(id: string, contents: string[], updatedAt: number): ChatSession {
  return {
    id,
    title: id,
    characterId: character.id,
    personaId: PRESET_PERSONAS[0].id,
    messages: contents.map((content, index) => ({
      id: `${id}-m${index}`,
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content,
      timestamp: updatedAt + index,
    })),
    updatedAt,
  };
}

function makeState(sessions: ChatSession[]): PersistedState {
  return {
    characters: [character],
    worldbooks: [worldbook],
    personas: [...PRESET_PERSONAS],
    sessions,
    summaries: [],
    activeSessionId: sessions[0]?.id ?? '',
    apiConfig: { ...DEFAULT_API_CONFIG, apiKey: 'sk-local' },
    mediaConfig: {
      image: { ...DEFAULT_MEDIA_CONFIG.image },
      voice: { ...DEFAULT_MEDIA_CONFIG.voice },
    },
    balance: null,
    textRules: [],
    extensions: [],
  };
}

// ── 同步：无 crypto.subtle 时的完整性（曾被修复的崩溃点） ────────────────────

test('同步边界: 无 crypto.subtle 时清单/增量/加解密全链路可用', async () => {
  storage.clear();
  clearSyncBaseline(RELAY);
  const state = makeState([makeSession('s1', ['开场', '回应'], 100)]);

  await withoutSubtle(async () => {
    const manifest = await buildSyncManifest(state, true);
    assert.equal(Object.keys(manifest.sessions).length, 1);
    assert.match(manifest.sessions.s1.hash, /^[0-9a-f]{64}$/);

    const { delta, nextManifest } = await computeSyncDelta(state, null, true);
    assert.equal(delta.sessions.length, 1);
    assert.equal(nextManifest.sessions.s1.hash, manifest.sessions.s1.hash);

    const packed = await encryptAndPackPayload(buildSyncBundle(state, true));
    const decoded = await unpackAndDecryptPayload(packed.payload, packed.keyStr);
    assert.equal(isSyncDeltaPayload(decoded), false);
  });
});

test('同步边界: 哈希在无 subtle 与有 subtle 两种环境一致（不会误判全量重传）', async () => {
  const state = makeState([makeSession('s-hash', ['同一份内容'], 500)]);
  const withSubtle = await buildSyncManifest(state, true);
  const without = await withoutSubtle(() => buildSyncManifest(state, true));
  assert.deepEqual(without.sessions, withSubtle.sessions);
  assert.deepEqual(without.characters, withSubtle.characters);
});

test('同步边界: 损坏/截断/篡改的密文都给出可读错误而不是崩溃', async () => {
  const state = makeState([makeSession('s-corrupt', ['内容'], 1)]);
  const packed = await encryptAndPackPayload(buildSyncBundle(state, true));

  await assert.rejects(() => unpackAndDecryptPayload('', packed.keyStr), /数据损坏|格式不正确/);
  await assert.rejects(() => unpackAndDecryptPayload('AAAA', packed.keyStr), /数据损坏|格式不正确/);

  // 篡改密文中间一个字节：AEAD 必须拒绝
  const tampered = Buffer.from(packed.payload, 'base64url');
  tampered[tampered.length - 5] ^= 0xff;
  await assert.rejects(
    () => unpackAndDecryptPayload(tampered.toString('base64url'), packed.keyStr),
    /解密失败|不匹配|数据损坏/
  );

  // 密钥截断
  await assert.rejects(
    () => unpackAndDecryptPayload(packed.payload, packed.keyStr.slice(0, 10)),
    /密钥长度|解密失败|不匹配/
  );

  // 未知加密方案
  const wrongScheme = Buffer.from(packed.payload, 'base64url');
  wrongScheme[0] = 9;
  await assert.rejects(
    () => unpackAndDecryptPayload(wrongScheme.toString('base64url'), packed.keyStr),
    /不支持的加密方案/
  );
});

test('同步边界: 空增量与带未知删除 ID 的增量都能安全合并', async () => {
  const local = makeState([makeSession('keep', ['开场'], 10)]);
  const emptyDelta = {
    schemaVersion: 2 as const,
    format: 'starlore-sync-delta' as const,
    exportedAt: 1,
    baseCreatedAt: null,
    includesImages: true,
    sessions: [],
    deletedSessionIds: ['不存在的会话'],
    characters: [],
    deletedCharacterIds: [],
    worldbooks: [],
    deletedWorldbookIds: [],
    personas: [],
    deletedPersonaIds: [],
    summaries: [],
    deletedSummaryIds: [],
    textRules: [],
    deletedTextRuleIds: [],
    extensions: [],
    deletedExtensionIds: [],
  };
  const merged = applySyncDelta(local, emptyDelta);
  assert.deepEqual(merged.sessions.map((s) => s.id), ['keep']);
  assert.equal(merged.characters.length, 1);
});

test('同步边界: 增量包字段缺失被归一化为空集合，不抛错', () => {
  const parsed = parseSyncPayload(
    JSON.stringify({ format: 'starlore-sync-delta', schemaVersion: 2 })
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.ok(isSyncDeltaPayload(parsed.payload));
  const delta = parsed.payload as unknown as Record<string, unknown>;
  assert.deepEqual(delta.sessions, []);
  assert.deepEqual(delta.deletedSessionIds, []);
  assert.equal(delta.includesImages, true);
});

test('同步边界: JSON 非法 / 缺角色 / 空字符串走失败分支而非抛出', () => {
  for (const bad of ['', 'not json', '[]', 'null', '{}', '{"schemaVersion":2}', '{"sessions":[]}']) {
    const parsed = parseSyncPayload(bad);
    assert.equal(parsed.ok, false, `应拒绝：${bad}`);
    if (!parsed.ok) assert.ok(parsed.error.length > 0);
  }
});

test('同步边界: 基准存储损坏或写满时降级为无基准', async () => {
  storage.clear();
  clearSyncBaseline(RELAY);

  storage.setItem(syncBaselineStorageKey(RELAY), '{"schemaVersion":2}');
  assert.equal(loadSyncBaseline(RELAY), null);
  // 读到脏数据后应清除，避免每次解析都失败
  assert.equal(storage.getItem(syncBaselineStorageKey(RELAY)), null);

  storage.setItem(syncBaselineStorageKey(RELAY), '{坏 JSON');
  assert.equal(loadSyncBaseline(RELAY), null);

  const state = makeState([makeSession('s-quota', ['x'], 1)]);
  const manifest = await buildSyncManifest(state, true);
  storage.failWrites = true;
  try {
    assert.equal(saveSyncBaseline(RELAY, manifest), false);
  } finally {
    storage.failWrites = false;
  }
});

test('同步边界: 基准键按通道归一化（大小写/尾斜杠/空白视为同一通道）', () => {
  assert.equal(
    syncBaselineStorageKey('https://Relay.Example.dev/'),
    syncBaselineStorageKey('  https://relay.example.dev  ')
  );
  assert.equal(syncBaselineStorageKey(''), syncBaselineStorageKey('   '));
  assert.notEqual(syncBaselineStorageKey(''), syncBaselineStorageKey(RELAY));
});

test('同步边界: 同步码解析覆盖缺 key、空 id、URL query 兼容与非法输入', () => {
  assert.deepEqual(parseCloudSyncCode('SL-abc.KEYKEY'), { id: 'abc', keyStr: 'KEYKEY' });
  assert.deepEqual(parseCloudSyncCode('  SL-abc.KEYKEY  '), { id: 'abc', keyStr: 'KEYKEY' });
  assert.equal(parseCloudSyncCode('SL-abc.'), null);
  assert.equal(parseCloudSyncCode('SL-.key'), null);
  assert.equal(parseCloudSyncCode('sl-abc.key'), null);
  assert.equal(parseCloudSyncCode(''), null);
  assert.equal(parseCloudSyncCode('随便写的'), null);

  const fragment = buildSyncShareUrl('https://site.example', '/rp/', 'SL-abc.KEY');
  assert.equal(extractSyncCodeFromUrl(fragment), 'SL-abc.KEY');
  assert.equal(
    extractSyncCodeFromUrl('https://site.example/rp/?sync=SL-old.KEY'),
    'SL-old.KEY'
  );
  assert.equal(extractSyncCodeFromUrl('https://site.example/rp/#other=1'), null);
  assert.equal(extractSyncCodeFromUrl('不是网址'), null);
  assert.equal(extractSyncToken(fragment), 'SL-abc.KEY');
  assert.equal(extractSyncToken('SL-abc.KEY'), 'SL-abc.KEY');
});

test('同步边界: 离线压缩码损坏时给出明确错误', async () => {
  const bundle = buildSyncBundle(makeState([makeSession('s-off', ['内容'], 1)]), true);
  const code = await encodeOfflineSyncCode(bundle);
  assert.ok(code.startsWith('SL1:'));
  const roundtrip = await decodeOfflineSyncCode(code);
  assert.equal(roundtrip.state.sessions.length, 1);

  await assert.rejects(() => decodeOfflineSyncCode('SL1:@@@@'), /./);
  await assert.rejects(() => decodeOfflineSyncCode('SL1:AAAA'), /./);
  await assert.rejects(() => decodeOfflineSyncCode('随便'), /SL1:/);
});

// ── 合并语义边界 ────────────────────────────────────────────────────────────

test('合并边界: 同 ID 不同进度的会话保留较新者并生成同步副本', () => {
  const local = makeState([makeSession('dup', ['A1', 'A2'], 200)]);
  const incoming = makeState([makeSession('dup', ['B1'], 100)]);

  const merged = mergePersistedState(local, incoming, { mode: 'merge' });
  const main = merged.sessions.find((s) => s.id === 'dup');
  assert.equal(main?.messages.length, 2, '应保留较新的本地进度');
  const copy = merged.sessions.find((s) => s.title.includes('同步副本'));
  assert.ok(copy, '较旧的一方应另存副本');
  assert.equal(copy?.messages.length, 1);
  assert.equal(new Set(merged.sessions.map((s) => s.id)).size, merged.sessions.length);
});

test('合并边界: 覆盖模式保留导入端配置，合并模式可按需保留本机密钥', () => {
  const local = makeState([makeSession('l', ['本地'], 10)]);
  local.apiConfig.apiKey = 'sk-local-secret';
  const incoming = makeState([makeSession('r', ['远端'], 20)]);
  incoming.apiConfig.apiKey = 'sk-remote';

  const overwrite = mergePersistedState(local, incoming, { mode: 'overwrite' });
  assert.equal(overwrite.apiConfig.apiKey, 'sk-remote');

  const mergeImported = mergePersistedState(local, incoming, { mode: 'merge' });
  assert.equal(mergeImported.apiConfig.apiKey, 'sk-remote');

  const mergeKeep = mergePersistedState(local, incoming, { mode: 'merge', keepLocalConfig: true });
  assert.equal(mergeKeep.apiConfig.apiKey, 'sk-local-secret');
});

test('合并边界: 活动会话不存在时回退到可用会话而不是留空', () => {
  const local = makeState([makeSession('only-local', ['x'], 5)]);
  local.activeSessionId = '已删除的会话';
  const merged = mergePersistedState(local, makeState([makeSession('incoming', ['y'], 9)]), {
    mode: 'merge',
  });
  assert.ok(merged.sessions.some((s) => s.id === merged.activeSessionId));
});

// ── 好感度边界 ──────────────────────────────────────────────────────────────

test('好感度边界: 越界/非有限/字符串数字都被收敛到 0–100', () => {
  assert.equal(clampAffection(-30), 0);
  assert.equal(clampAffection(0), 0);
  assert.equal(clampAffection(100), 100);
  assert.equal(clampAffection(1e9), 100);
  assert.equal(clampAffection(Number.NaN), 30);
  assert.equal(clampAffection(Number.POSITIVE_INFINITY), 30);
  assert.equal(clampAffection(39.6), 40);

  const status = readCharacterAffection({ '甲_好感': '999', '甲_心情': '非常生气的样子但还在忍耐' }, '甲');
  assert.equal(status.score, 100);
  // 心情超长应截断到 16 字，避免撑破徽标
  assert.ok(status.mood.length <= 16);

  const invalid = readCharacterAffection({ '乙_好感': 'abc' }, '乙');
  assert.equal(invalid.score, 30, '非法字符串回落到初始基线');
});

test('好感度边界: 档位分界点严格按 20/40/60/80 划分', () => {
  assert.equal(affectionTier(19).label, '戒备疏离');
  assert.equal(affectionTier(20).label, '礼貌试探');
  assert.equal(affectionTier(39).label, '礼貌试探');
  assert.equal(affectionTier(40).label, '熟悉信任');
  assert.equal(affectionTier(59).label, '熟悉信任');
  assert.equal(affectionTier(60).label, '亲近信赖');
  assert.equal(affectionTier(79).label, '亲近信赖');
  assert.equal(affectionTier(80).label, '倾心深信');
  assert.equal(affectionTier(100).label, '倾心深信');
  assert.equal(affectionTier(-5).label, '戒备疏离', '负分按 0 处理');
});

test('好感度边界: 初始值优先于关系关键词，非有限值回退关键词', () => {
  assert.deepEqual(inferInitialAffection({ initialAffection: 77 }), { score: 77, mood: '亲近' });
  assert.equal(inferInitialAffection({ initialAffection: 0 }).mood, '戒备');
  assert.equal(inferInitialAffection({ initialAffection: Number.NaN, relationships: '恋人' }).score, 82);
  assert.equal(inferInitialAffection({ relationships: '世仇' }).score, 5);
  assert.equal(inferInitialAffection({}).score, 30);
});

test('好感度记录边界: 同名角色只取首个种子、无可追踪角色返回空、缺快照不产生记录', () => {
  const messages: ChatMessage[] = [
    { id: 'm1', role: 'user', content: '你好', timestamp: 1 },
    { id: 'm2', role: 'assistant', content: '嗯', timestamp: 2, variables: { '无名_好感': 50 } },
  ];

  assert.deepEqual(buildAffectionHistory(messages, []), []);

  const entries = buildAffectionHistory(messages, [
    { name: '  ' },
    { name: '甲', initialAffection: 30 },
    { name: '甲', initialAffection: 90 },
  ]);
  assert.equal(entries.length, 0, '没有变量的消息不产生记录');

  const withVars = buildAffectionHistory(
    [{ ...messages[1], variables: { '甲_好感': 31, '甲_心情': '平静' } }],
    [{ name: '甲', initialAffection: 30 }]
  );
  assert.equal(withVars.length, 1);
  assert.equal(withVars[0].delta, 1);
  assert.equal(withVars[0].characterName, '甲');
});

// ── 接口配置档边界 ──────────────────────────────────────────────────────────

function baseConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    ...DEFAULT_API_CONFIG,
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-a',
    model: 'deepseek-chat',
    ...overrides,
  };
}

test('配置档边界: 脏档位被过滤，活动 ID 失效时自动落到第一档', () => {
  const dirty = baseConfig({
    profiles: [
      { id: 'ok', name: '正常档', config: { baseUrl: 'https://a', apiKey: 'k', model: 'm' } as never, createdAt: 1, updatedAt: 1 },
      null as never,
      { id: 'no-name', config: {} as never, createdAt: 1, updatedAt: 1 } as never,
    ],
    activeProfileId: '不存在',
  });
  const fixed = ensureApiProfiles(dirty);
  assert.equal(fixed.profiles?.length, 1);
  assert.equal(fixed.activeProfileId, 'ok');
  assert.equal(fixed.baseUrl, 'https://api.deepseek.com/v1', '顶层字段不被档位覆盖');
});

test('配置档边界: 切换不存在的档位返回原对象，删最后一档为无操作', () => {
  const config = ensureApiProfiles(baseConfig());
  assert.equal(switchApiProfile(config, '不存在'), config);
  assert.equal(deleteApiProfile(config, config.activeProfileId!), config);
  assert.equal(renameApiProfile(config, '不存在', '新名'), config);
  assert.equal(renameApiProfile(config, config.activeProfileId!, '   '), config);
});

test('配置档边界: 另存/重命名重名自动加序号，编辑回写不污染其它档', () => {
  let config = ensureApiProfiles(baseConfig());
  const firstId = config.activeProfileId!;
  config = saveApiProfile(config, 'DeepSeek');
  config = saveApiProfile(config, 'DeepSeek');
  const names = config.profiles!.map((p) => p.name);
  assert.equal(new Set(names).size, names.length, '档位名必须唯一');

  const secondId = config.activeProfileId!;
  config = { ...config, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' };
  config = mirrorActiveProfile(config);

  const other = config.profiles!.find((p) => p.id === firstId)!;
  assert.equal(other.config.baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(config.profiles!.find((p) => p.id === secondId)!.config.baseUrl, 'https://api.openai.com/v1');

  const switched = switchApiProfile(config, firstId);
  assert.equal(switched.baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(switched.activeProfileId, firstId);
});
