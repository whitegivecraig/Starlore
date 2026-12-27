import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';

import { FALLBACK_CHARACTER } from '../src/data/defaults.ts';
import type { Worldbook } from '../src/types/index.ts';
import { buildTavernCardPayload, exportTavernCardJson } from '../src/utils/cardExport.ts';
import { characterBookToWorldbook, parseTavernCardJson } from '../src/utils/cardImport.ts';
import {
  CHARX_MAX_FILE_BYTES,
  CHARX_MAX_TOTAL_BYTES,
  extractCharxFiles,
  isZipBytes,
  parseCharxBuffer,
  sanitizeZipEntryPath,
} from '../src/utils/charxImport.ts';
import { detectForeignPackFormat, loadCharxAdapter } from '../src/utils/packAdapters.ts';
import { makeRule } from '../src/utils/regexRules.ts';
import { matchWorldbook } from '../src/utils/worldbookMatch.ts';

/* ── 最小 ZIP 构造器（测试用） ───────────────────────────── */

interface ZipTestEntry {
  name: string;
  data: Buffer;
  method?: 0 | 8;
  /** 可选伪造 header 里的 uncompressedSize（用于模拟撒谎头部的 ZIP 炸弹） */
  fakeUncompressedSize?: number;
}

function buildZip(entries: ZipTestEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const method = entry.method ?? 0;
    const compressed = method === 8 ? zlib.deflateRawSync(entry.data) : entry.data;
    const uncompressedSize = entry.fakeUncompressedSize ?? entry.data.length;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(0, 14); // crc (ignored by thin reader)
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(uncompressedSize, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localParts.push(lfh, nameBuf, compressed);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4); // version made by
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(0x0800, 8); // UTF-8 flag
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(0, 16); // crc
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(uncompressedSize, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra len
    cdh.writeUInt16LE(0, 32); // comment len
    cdh.writeUInt32LE(offset, 42);
    cdParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

/* ── ST V3 导出往返 & regex_scripts flags/placement ──────── */

test('ST V3 export: specVersion defaults to v2 and switches to v3 when requested', () => {
  const v2Json = JSON.parse(exportTavernCardJson(FALLBACK_CHARACTER));
  assert.equal(v2Json.spec, 'chara_card_v2');
  assert.equal(v2Json.spec_version, '2.0');

  const v3Json = JSON.parse(exportTavernCardJson(FALLBACK_CHARACTER, undefined, { specVersion: 'v3' }));
  assert.equal(v3Json.spec, 'chara_card_v3');
  assert.equal(v3Json.spec_version, '3.0');
});

test('ST V3 round-trip: preserves regex_scripts findRegex flags, placement subset, and lorebook meta', () => {
  const sourceCard = {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: '汐月',
      description: '港城档案员。',
      first_mes: '门没锁。',
      extensions: {
        regex_scripts: [
          {
            scriptName: '大小写敏感替换',
            findRegex: '/SecretTag/imms',
            replaceString: '[隐藏]',
            placement: [1, 2, 2, 99, -1],
            disabled: false,
          },
          {
            scriptName: '无标志正则',
            findRegex: '/foo\\d+/',
            replaceString: 'bar',
            placement: [5, 'bad'],
          },
        ],
      },
      character_book: {
        name: '港城秘档',
        entries: [
          {
            keys: ['Cat'],
            content: '严格大小写且整词匹配。',
            case_sensitive: true,
            match_whole_words: true,
            group: 'weather',
            insertion_order: 20,
          },
          {
            keys: ['rain'],
            content: '雨天条目。',
            extensions: { case_sensitive: false, group: 'weather' },
            insertion_order: 50,
          },
        ],
      },
    },
  };

  const imported = parseTavernCardJson(sourceCard);
  assert.ok(imported && imported.characters.length === 1);
  const char = imported.characters[0];
  const wb = char.attachWorldbook;
  assert.ok(wb);
  assert.equal(char.importedTextRules?.[0]?.flags, 'ims');

  const exported = JSON.parse(exportTavernCardJson(char, wb, { specVersion: 'v3' }));
  assert.equal(exported.spec, 'chara_card_v3');
  assert.equal(exported.spec_version, '3.0');

  const scripts = exported.data.extensions.regex_scripts as Array<Record<string, unknown>>;
  assert.equal(scripts.length, 2);
  assert.equal(scripts[0].findRegex, '/SecretTag/ims');
  assert.deepEqual(scripts[0].placement, [1, 2]);
  assert.equal(scripts[1].findRegex, '/foo\\d+/');
  assert.deepEqual(scripts[1].placement, [5]);

  const exportedEntries = exported.data.character_book.entries as Array<Record<string, unknown>>;
  assert.equal(exportedEntries[0].case_sensitive, true);
  assert.equal(exportedEntries[0].match_whole_words, true);
  assert.equal(exportedEntries[0].group, 'weather');
  assert.equal(exportedEntries[1].case_sensitive, false);
  assert.equal(exportedEntries[1].group, 'weather');

  // 额外支持从 TextRule[] 映射 regex_scripts
  const payloadWithRules = buildTavernCardPayload(
    FALLBACK_CHARACTER,
    undefined,
    'chara_card_v3',
    {
      regexScripts: [
        makeRule({ name: '去标记', find: '<ooc>.*?</ooc>', replace: '', flags: 'igs', enabled: true }),
      ],
    }
  );
  const mappedScripts = (payloadWithRules.data as Record<string, unknown>).extensions as {
    regex_scripts: Array<Record<string, unknown>>;
  };
  assert.equal(mappedScripts.regex_scripts[0].findRegex, '/<ooc>.*?</ooc>/igs');
  assert.equal(mappedScripts.regex_scripts[0].disabled, false);
  assert.deepEqual(mappedScripts.regex_scripts[0].placement, [2]);
});

/* ── Lorebook case_sensitive / match_whole_words / group ─── */

test('worldbookMatch: case_sensitive, match_whole_words, and mutually exclusive group', () => {
  const wb = characterBookToWorldbook(
    {
      name: '规则测试',
      entries: [
        {
          name: 'CS-Cat',
          keys: ['Cat'],
          content: 'Case sensitive cat',
          case_sensitive: true,
          match_whole_words: true,
          insertion_order: 10,
        },
        {
          name: 'CI-Default',
          keys: ['lantern'],
          content: 'Legacy default behavior',
          insertion_order: 10,
        },
        {
          name: 'Group-High',
          keys: ['storm'],
          content: '暴风雪规则',
          group: 'weather',
          insertion_order: 10,
        },
        {
          name: 'Group-Low',
          keys: ['storm'],
          content: '小雨规则',
          group: 'weather',
          insertion_order: 50,
        },
        {
          name: 'Group-Tie-First',
          keys: ['tide'],
          content: '潮汐先',
          group: 'sea',
          insertion_order: 30,
        },
        {
          name: 'Group-Tie-Second',
          keys: ['tide'],
          content: '潮汐后',
          group: 'sea',
          insertion_order: 30,
        },
      ],
    },
    '测试'
  ) as Worldbook;
  assert.ok(wb);

  // 小写 cat 不命中 case_sensitive: true
  assert.deepEqual(
    matchWorldbook(wb, { fullText: 'the cat sat', recent: ['the cat sat'], seed: 's1' }).entries.map((e) => e.title),
    []
  );
  // Category 不命中 match_whole_words: true
  assert.deepEqual(
    matchWorldbook(wb, { fullText: 'Catalog and Catgirl', recent: ['Catalog and Catgirl'], seed: 's1' }).entries.map((e) => e.title),
    []
  );
  // 独立大写 Cat 命中
  assert.deepEqual(
    matchWorldbook(wb, { fullText: 'Look at the Cat!', recent: ['Look at the Cat!'], seed: 's1' }).entries.map((e) => e.title),
    ['CS-Cat']
  );
  // 缺省字段沿用既有不区分大小写子串行为
  assert.deepEqual(
    matchWorldbook(wb, { fullText: 'LANTERNS glow', recent: ['LANTERNS glow'], seed: 's1' }).entries.map((e) => e.title),
    ['CI-Default']
  );
  // 同互斥组不同 order：只保留 order 更小（优先级更高）的条目
  assert.deepEqual(
    matchWorldbook(wb, { fullText: 'a storm approaches', recent: ['a storm approaches'], seed: 's1' }).entries.map((e) => e.title),
    ['Group-High']
  );
  // 同互斥组相同 order：确定性保留原顺序靠前的条目
  assert.deepEqual(
    matchWorldbook(wb, { fullText: 'the tide rises', recent: ['the tide rises'], seed: 's1' }).entries.map((e) => e.title),
    ['Group-Tie-First']
  );
});

test('worldbookMatch: case_sensitive respects scanDepth and sticky/cooldown history', () => {
  const wb = characterBookToWorldbook(
    {
      name: '时序测试',
      entries: [
        {
          name: 'CS-Depth',
          keys: ['Echo'],
          content: '大写 Echo',
          case_sensitive: true,
          scan_depth: 1,
        },
        {
          name: 'CS-Sticky',
          keys: ['Flare'],
          content: '大写 Flare',
          case_sensitive: true,
          extensions: { sticky: 2 },
        },
      ],
    },
    '测试'
  ) as Worldbook;

  assert.deepEqual(
    matchWorldbook(wb, { fullText: 'Echo echo', recent: ['Echo', 'echo'], seed: 's' }).entries.map((e) => e.title),
    []
  );
  assert.deepEqual(
    matchWorldbook(wb, { fullText: 'Echo', recent: ['Echo'], seed: 's' }).entries.map((e) => e.title),
    ['CS-Depth']
  );
  assert.deepEqual(
    matchWorldbook(wb, { fullText: 'flare later', recent: ['flare', 'later'], seed: 's' }).entries.map((e) => e.title),
    []
  );
  const stickyHit = matchWorldbook(wb, { fullText: 'Flare later', recent: ['Flare', 'later'], seed: 's' });
  assert.deepEqual(stickyHit.entries.map((e) => e.title), ['CS-Sticky']);
  assert.equal(stickyHit.reasons[stickyHit.entries[0].id], 'sticky');
});

/* ── .charx 解析器：stored / deflate / 安全边界 ──────────── */

test('charxImport: parses stored(0) and deflate(8) archives with embedded assets and blocks remote URLs', async () => {
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const fakeAudio = Buffer.from('ID3-fake-mp3-data', 'utf8');
  const card = {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: '星舰导航员',
      description: '守在舰桥的观测者。',
      first_mes: '航线已锁定。',
      assets: [
        { type: 'icon', name: 'main', uri: 'embeded://assets/icon/main.png', ext: 'png' },
        { type: 'emotion', name: 'happy', uri: 'embeded://assets/emotion/happy.png', ext: 'png' },
        { type: 'background', name: 'remote', uri: 'https://evil.example/track.png', ext: 'png' },
      ],
      character_book: {
        name: '航图',
        entries: [{ keys: ['跃迁'], content: '需要充能 30 秒。' }],
      },
    },
  };

  for (const method of [0, 8] as const) {
    const zip = buildZip([
      { name: 'card.json', data: Buffer.from(JSON.stringify(card), 'utf8'), method },
      { name: 'assets/icon/main.png', data: fakePng, method },
      { name: 'assets/emotion/happy.png', data: fakePng, method },
      { name: 'assets/bgm/bridge.mp3', data: fakeAudio, method },
    ]);
    assert.equal(isZipBytes(zip), true);

    const parsed = await parseCharxBuffer(zip);
    assert.equal(parsed.characters.length, 1);
    const ch = parsed.characters[0];
    assert.equal(ch.name, '星舰导航员');
    assert.ok(ch.avatar.startsWith('data:image/png;base64,'));
    assert.ok(ch.emotionAvatars?.happy?.startsWith('data:image/png;base64,'));
    assert.ok(parsed.mediaAssets['assets/bgm/bridge.mp3']?.startsWith('data:audio/mpeg;base64,'));
    assert.equal(ch.attachWorldbook?.name, '航图');
    assert.ok(
      parsed.warnings.some((w) => w.includes('已忽略 1 个外链')),
      `method=${method} 应继续拦截外链并给出 warning`
    );
  }
});

test('charxImport: rejects path traversal entries', async () => {
  assert.equal(sanitizeZipEntryPath('../evil.json'), null);
  assert.equal(sanitizeZipEntryPath('assets/../../secret'), null);
  assert.equal(sanitizeZipEntryPath('/etc/passwd'), null);
  assert.equal(sanitizeZipEntryPath('C:\\Windows\\system32'), null);
  assert.equal(sanitizeZipEntryPath('assets/ok\0.png'), null);
  assert.equal(sanitizeZipEntryPath('assets/emotion/happy.png'), 'assets/emotion/happy.png');

  const traversalZip = buildZip([
    { name: '../escape.txt', data: Buffer.from('boom', 'utf8'), method: 0 },
  ]);
  await assert.rejects(() => extractCharxFiles(traversalZip), /非法|越界/);

  const parsed = await parseCharxBuffer(traversalZip);
  assert.equal(parsed.characters.length, 0);
  assert.ok(parsed.warnings[0]?.includes('非法') || parsed.warnings[0]?.includes('越界'));
});

test('charxImport: rejects ZIP bombs exceeding per-file (8 MB) or total (32 MB) hard limits', async () => {
  // 1) 撒谎头部：header 只写 10 字节，但 deflate 实际解压 > 8 MB
  const bigZero = Buffer.alloc(CHARX_MAX_FILE_BYTES + 64 * 1024, 0);
  const lyingBombZip = buildZip([
    { name: 'assets/bomb.png', data: bigZero, method: 8, fakeUncompressedSize: 10 },
  ]);
  assert.ok(lyingBombZip.length < 64 * 1024, '合成炸弹压缩后应非常小');
  await assert.rejects(() => extractCharxFiles(lyingBombZip), /8 MB/);

  const parsedLying = await parseCharxBuffer(lyingBombZip);
  assert.equal(parsedLying.characters.length, 0);
  assert.ok(parsedLying.warnings[0]?.includes('8 MB'));

  // 2) 声明总解压体积超过 32 MB（多个 ≤ 8 MB 条目叠加）
  const chunk = Buffer.from('ok');
  const totalBombZip = buildZip([
    { name: 'a.bin', data: chunk, fakeUncompressedSize: 8 * 1024 * 1024 },
    { name: 'b.bin', data: chunk, fakeUncompressedSize: 8 * 1024 * 1024 },
    { name: 'c.bin', data: chunk, fakeUncompressedSize: 8 * 1024 * 1024 },
    { name: 'd.bin', data: chunk, fakeUncompressedSize: 8 * 1024 * 1024 },
    { name: 'e.bin', data: chunk, fakeUncompressedSize: 1 },
  ]);
  assert.equal(CHARX_MAX_TOTAL_BYTES, 32 * 1024 * 1024);
  await assert.rejects(() => extractCharxFiles(totalBombZip), /32 MB/);
});

test('packAdapters: detectForeignPackFormat and lazy loadCharxAdapter', async () => {
  const zipHeader = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
  const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(detectForeignPackFormat('alice.charx'), 'charx');
  assert.equal(detectForeignPackFormat('renamed.bin', zipHeader), 'charx');
  assert.equal(detectForeignPackFormat('card.bin', pngHeader), 'st-png');
  assert.equal(detectForeignPackFormat('pack.starlorepack'), 'starlorepack');
  assert.equal(detectForeignPackFormat('my_lorebook.json'), 'lorebook');
  assert.equal(detectForeignPackFormat('card.json'), 'st-json');
  assert.equal(detectForeignPackFormat('notes.txt'), 'unknown');

  const adapter = await loadCharxAdapter();
  const zip = buildZip([
    {
      name: 'card.json',
      data: Buffer.from(JSON.stringify({ spec: 'chara_card_v3', data: { name: '懒加载角色', first_mes: 'hi' } })),
      method: 8,
    },
  ]);
  const adapted = await adapter.adaptCharxToPack(zip, '懒加载测试');
  assert.ok(adapted);
  assert.equal(adapted.pack.adaptedFrom?.platform, 'risuai');
  assert.equal(adapted.pack.characters[0]?.name, '懒加载角色');
});
