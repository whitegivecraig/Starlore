import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  addFeedSource,
  checkMinAppVersion,
  checkPackDependencies,
  FEED_SOURCES_KEY,
  fetchAndVerifyPackText,
  fetchValidatedFeed,
  isAllowedFeedUrl,
  mergeFeedResults,
  parseDiscoverFeedJson,
  readFeedSources,
  removeFeedSource,
  resolvePackDownloadUrl,
  updateFeedSourceMeta,
  validateFeedUrl,
  verifyPackSha256,
} from '../src/utils/discoverFeed.ts';
import { sha256Hex } from '../src/utils/sha256.ts';
import type { StorageLike } from '../src/utils/uiPrefs.ts';

function createMemoryStorage(): StorageLike & { dump: () => Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

test('feedV2: 100% compatible with v1 feeds and bare item arrays', () => {
  const v1 = parseDiscoverFeedJson(
    JSON.stringify({
      name: '旧版源',
      license: 'CC0-1.0',
      items: [{ id: 'c1', name: '旧角色', personality: '温和', firstMessage: '你好' }],
      packs: [
        {
          id: 'legacy-pack',
          name: '旧模组包',
          version: '1.0.0',
          downloadUrl: 'https://example.com/legacy.starlorepack.json',
        },
      ],
    })
  );
  assert.equal(v1.schemaVersion, 1);
  assert.equal(v1.items.length, 1);
  assert.equal(v1.packs.length, 1);
  assert.equal(v1.packs[0].sha256, undefined);
  assert.equal(v1.packs[0].dependencies, undefined);

  const bare = parseDiscoverFeedJson(
    JSON.stringify([{ name: '裸数组角色', personality: '直爽', firstMessage: '嗨' }])
  );
  assert.equal(bare.schemaVersion, 1);
  assert.equal(bare.items.length, 1);
  assert.equal(bare.packs.length, 0);
});

test('feedV2: parses v2 metadata (sha256, dependencies, summary, updatedAt)', async () => {
  const digest = await sha256Hex('sample-pack-content');
  const feed = parseDiscoverFeedJson(
    JSON.stringify({
      schemaVersion: 2,
      name: '星语静态源',
      license: 'MIT',
      description: '社区精选',
      homepage: 'https://example.github.io/packs/',
      generatedAt: '2026-12-27T00:00:00.000Z',
      items: [],
      packs: [
        {
          id: 'mist-harbor',
          name: '雾港谜案',
          version: '2.1.0',
          downloadUrl: './mist-harbor.starlorepack.json',
          sha256: `SHA256:${digest.toUpperCase()}`,
          dependencies: ['core-rules', 'core-rules', '  ui-theme  ', ''],
          summary: { characters: 2, worldbooks: 1, extensions: 1, hasPlot: true },
          updatedAt: '2026-12-27T00:00:00.000Z',
        },
      ],
    })
  );
  assert.equal(feed.schemaVersion, 2);
  assert.equal(feed.description, '社区精选');
  assert.equal(feed.packs[0].sha256, digest.toLowerCase());
  assert.deepEqual(feed.packs[0].dependencies, ['core-rules', 'ui-theme']);
  assert.deepEqual(feed.packs[0].summary, {
    characters: 2,
    worldbooks: 1,
    extensions: 1,
    hasPlot: true,
  });
});

test('feedV2: strictly enforces HTTPS (allowing only localhost / 127.0.0.1 over HTTP)', () => {
  assert.equal(isAllowedFeedUrl('https://example.github.io/packs/feed.json'), true);
  assert.equal(isAllowedFeedUrl('https://cdn.example.com:8443/feed.json'), true);
  assert.equal(isAllowedFeedUrl('http://localhost:5173/feed.json'), true);
  assert.equal(isAllowedFeedUrl('http://127.0.0.1:8080/feed.json'), true);

  const rejected = [
    '',
    'not-a-url',
    'http://example.com/feed.json',
    'http://localhost.evil.com/feed.json',
    'http://127.0.0.1.evil.com/feed.json',
    'http://192.168.1.5/feed.json',
    'ftp://example.com/feed.json',
    'javascript:alert(1)',
    'data:application/json,{}',
    'file:///etc/passwd',
    'https://user:pass@example.com/feed.json',
  ];
  for (const url of rejected) {
    const res = validateFeedUrl(url);
    assert.equal(res.ok, false, `Expected rejected URL: ${url}`);
  }

  const resolved = resolvePackDownloadUrl('./a.starlorepack.json', 'https://u.github.io/repo/feed.json');
  assert.equal(resolved.ok, true);
  if (resolved.ok) assert.equal(resolved.url, 'https://u.github.io/repo/a.starlorepack.json');

  const resolvedBad = resolvePackDownloadUrl('http://evil.com/a.starlorepack.json', 'https://u.github.io/repo/feed.json');
  assert.equal(resolvedBad.ok, false);
});

test('feedV2: persists multi-source subscriptions in uiPrefs and drops tampered HTTP URLs', () => {
  const storage = createMemoryStorage();

  const bad = addFeedSource('http://evil.example/feed.json', { storage });
  assert.equal(bad.ok, false);
  assert.equal(bad.sources.length, 0);

  const first = addFeedSource('https://one.example/feed.json', { label: '源一', storage });
  assert.equal(first.ok, true);
  assert.equal(first.sources.length, 1);

  const dup = addFeedSource('https://one.example/feed.json', { storage });
  assert.equal(dup.ok, false);

  const second = addFeedSource('http://127.0.0.1:8787/feed.json', { label: '本机调试', storage });
  assert.equal(second.ok, true);
  assert.equal(second.sources.length, 2);

  if (first.ok) {
    const updated = updateFeedSourceMeta(
      first.source.id,
      { feedName: '社区源', schemaVersion: 2, lastStatus: 'ok', packCount: 3 },
      storage
    );
    assert.equal(updated[0].feedName, '社区源');
    assert.equal(updated[0].schemaVersion, 2);
    assert.equal(updated[0].packCount, 3);

    // 模拟外部篡改写入非法 HTTP 源：读取时自动剔除
    const rawList = JSON.parse(storage.dump()[FEED_SOURCES_KEY]);
    rawList.push({ id: 'bad-id', url: 'http://attacker.invalid/feed.json', enabled: true, addedAt: 1 });
    storage.setItem(FEED_SOURCES_KEY, JSON.stringify(rawList));
    const sanitized = readFeedSources(storage);
    assert.equal(sanitized.length, 2);

    const afterRemove = removeFeedSource(first.source.id, storage);
    assert.equal(afterRemove.length, 1);
    assert.equal(afterRemove[0].url, 'http://127.0.0.1:8787/feed.json');
  }
});

test('feedV2: rejects insecure redirect downgrade during manual fetch', async () => {
  await assert.rejects(
    () =>
      fetchValidatedFeed('http://insecure.example/feed.json', async () => {
        throw new Error('should not be called');
      }),
    /https:\/\//
  );

  await assert.rejects(
    () =>
      fetchValidatedFeed('https://safe.example/feed.json', async () => {
        const res = new Response('{}', { status: 200 });
        Object.defineProperty(res, 'url', { value: 'http://downgraded.example/feed.json' });
        return res;
      }),
    /重定向到不安全地址/
  );
});

test('feedV2: verifies package sha256 and refuses tampered or malformed hashes', async () => {
  const cleanText = JSON.stringify({ format: 'starlorepack', schemaVersion: 2, name: '干净包', worldbooks: [{ id: 'w1' }] });
  const digest = await sha256Hex(cleanText);

  const ok = await verifyPackSha256(cleanText, digest);
  assert.equal(ok.ok, true);
  assert.equal(ok.actual, digest);

  const okPrefix = await verifyPackSha256(cleanText, `sha256:${digest.toUpperCase()}`);
  assert.equal(okPrefix.ok, true);

  const v1Compat = await verifyPackSha256(cleanText, undefined);
  assert.equal(v1Compat.ok, true);

  const tampered = await verifyPackSha256(`${cleanText} `, digest);
  assert.equal(tampered.ok, false);
  assert.match(tampered.reason ?? '', /篡改|SHA-256/);

  const malformed = await verifyPackSha256(cleanText, 'not-a-valid-sha256');
  assert.equal(malformed.ok, false);
  assert.match(malformed.reason ?? '', /格式无效/);

  // 端到端 fetchAndVerifyPackText：篡改直接抛错拒装
  await assert.rejects(
    () =>
      fetchAndVerifyPackText(
        {
          downloadUrl: './pack.starlorepack.json',
          sourceUrl: 'https://example.github.io/packs/feed.json',
          sha256: digest,
        },
        async () => new Response(`${cleanText}!`, { status: 200 })
      ),
    /SHA-256 完整性校验失败/
  );
});

test('feedV2: enforces minAppVersion compatibility gate', () => {
  assert.equal(checkMinAppVersion(undefined, '0.7.4').compatible, true);
  assert.equal(checkMinAppVersion('0.7.4', '0.7.4').compatible, true);
  assert.equal(checkMinAppVersion('0.7.0', '0.7.4').compatible, true);

  const tooOld = checkMinAppVersion('0.8.0', '0.7.4');
  assert.equal(tooOld.compatible, false);
  assert.match(tooOld.reason ?? '', /升级/);

  const invalid = checkMinAppVersion('next-gen', '0.7.4');
  assert.equal(invalid.compatible, false);
  assert.match(invalid.reason ?? '', /格式无法识别/);
});

test('feedV2: reports missing pack dependencies cleanly without a solver', () => {
  const none = checkPackDependencies(undefined, ['a']);
  assert.deepEqual(none.missing, []);
  assert.equal(none.hint, undefined);

  const partial = checkPackDependencies(['core', 'theme', 'audio'], ['core'], ['theme']);
  assert.deepEqual(partial.satisfied, ['core']);
  assert.deepEqual(partial.missing, ['theme', 'audio']);
  assert.match(partial.hint ?? '', /theme、audio/);
  assert.match(partial.hint ?? '', /theme 可在当前订阅源中找到/);

  const full = checkPackDependencies(['core', 'theme'], ['core', 'theme']);
  assert.deepEqual(full.missing, []);
  assert.equal(full.hint, undefined);
});

test('feedV2: merges multiple feeds and keeps newer semver for duplicate pack IDs', () => {
  const merged = mergeFeedResults([
    {
      sourceUrl: 'https://a.example/feed.json',
      feed: {
        items: [{ id: 'c1', name: 'A角色' }],
        packs: [{ id: 'shared', version: '1.0.0' }, { id: 'only-a', version: '0.1.0' }],
      },
    },
    {
      sourceUrl: 'https://b.example/feed.json',
      feed: {
        items: [{ id: 'c1', name: 'B角色' }],
        packs: [{ id: 'shared', version: '1.2.0' }],
      },
    },
  ]);
  assert.equal(merged.items.length, 2);
  assert.equal(merged.packs.length, 2);
  const shared = merged.packs.find((p) => p.id === 'shared');
  assert.equal(shared?.version, '1.2.0');
  assert.equal(shared?.sourceUrl, 'https://b.example/feed.json');
});

test('feedV2: scripts/build-feed.mjs scans .starlorepack.json and emits valid Feed v2', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'starlore-feed-v2-'));
  try {
    const pack1Raw = JSON.stringify(
      {
        format: 'starlorepack',
        schemaVersion: 2,
        id: 'mist-pack',
        name: '雾港谜案',
        version: '1.3.0',
        description: '静态测试模组包',
        author: 'Creator',
        license: 'MIT',
        tags: ['悬疑', '跑团'],
        minAppVersion: '0.7.0',
        dependencies: ['base-rules'],
        hardwarePresets: ['local8g'],
        characters: [{ id: 'ch-1', name: '侦探' }],
        worldbooks: [{ id: 'wb-1', name: '雾港' }],
        extensions: [{ id: 'ext-1', name: '面板' }],
        plot: { enabled: true, premise: '雾夜失踪' },
        customTheme: { name: '雾蓝', tokens: { '--accent': '#38bdf8' } },
      },
      null,
      2
    );
    const pack2Raw = JSON.stringify({
      format: 'starlorepack',
      schemaVersion: 1,
      name: '极简世界书包',
      worldbooks: [{ id: 'wb-2', name: '古籍' }],
    });

    writeFileSync(path.join(tmpDir, 'mist.starlorepack.json'), pack1Raw, 'utf8');
    writeFileSync(path.join(tmpDir, 'simple-wb.starlorepack.json'), pack2Raw, 'utf8');
    writeFileSync(path.join(tmpDir, 'broken.starlorepack.json'), '{bad json', 'utf8');
    writeFileSync(path.join(tmpDir, 'ignored.json'), '{"hello":"world"}', 'utf8');

    const outPath = path.join(tmpDir, 'feed.json');
    execFileSync(
      process.execPath,
      [
        path.resolve('scripts/build-feed.mjs'),
        '--dir',
        tmpDir,
        '--out',
        outPath,
        '--base-url',
        'https://example.github.io/packs/',
        '--name',
        '测试静态订阅源',
        '--license',
        'CC-BY-4.0',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    const rawFeed = readFileSync(outPath, 'utf8');
    const feed = parseDiscoverFeedJson(rawFeed);
    assert.equal(feed.schemaVersion, 2);
    assert.equal(feed.name, '测试静态订阅源');
    assert.equal(feed.license, 'CC-BY-4.0');
    assert.ok(feed.generatedAt);
    assert.equal(feed.packs.length, 2);

    const mist = feed.packs.find((p) => p.id === 'mist-pack');
    assert.ok(mist);
    assert.equal(mist.version, '1.3.0');
    assert.equal(mist.downloadUrl, 'https://example.github.io/packs/mist.starlorepack.json');
    assert.equal(mist.sizeBytes, Buffer.byteLength(pack1Raw, 'utf8'));
    assert.equal(mist.sha256, await sha256Hex(pack1Raw));
    assert.equal(mist.minAppVersion, '0.7.0');
    assert.deepEqual(mist.dependencies, ['base-rules']);
    assert.deepEqual(mist.summary, {
      characters: 1,
      worldbooks: 1,
      textRules: 0,
      extensions: 1,
      promptBlocks: 0,
      hasCustomTheme: true,
      hasPlot: true,
    });
    assert.equal((await verifyPackSha256(pack1Raw, mist.sha256)).ok, true);
    assert.equal((await verifyPackSha256(`${pack1Raw}\n`, mist.sha256)).ok, false);

    // 校验非 HTTPS --base-url 被拒绝
    assert.throws(() =>
      execFileSync(
        process.execPath,
        [path.resolve('scripts/build-feed.mjs'), '--dir', tmpDir, '--base-url', 'http://evil.com/'],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      )
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
