import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildReleaseAssetUrl,
  compareSemver,
  isUpdateSnoozed,
  normalizePolicy,
  parseCdnPackage,
  parseUpdatePayload,
  readGitHubPolicy,
  resolveUpdateLevel,
  snoozeUpdate,
} from '../src/utils/appUpdater.ts';

const memo = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => memo.get(k) ?? null,
  setItem: (k: string, v: string) => {
    memo.set(k, v);
  },
  removeItem: (k: string) => {
    memo.delete(k);
  },
  clear: () => memo.clear(),
  key: () => null,
  get length() {
    return memo.size;
  },
} as unknown as Storage;

test('update policy: resolveUpdateLevel maps policy and version floor to a level', () => {
  // 已是最新或本地反而更新，任何策略都不该提示
  assert.equal(resolveUpdateLevel('0.3.0', '0.3.0', '0.2.0', 'force'), 'none');
  assert.equal(resolveUpdateLevel('0.3.4', '0.3.0', '0.2.0', 'force'), 'none');

  // 三档基础语义
  assert.equal(resolveUpdateLevel('0.3.0', '0.3.1', '0.2.0', 'notice'), 'optional');
  assert.equal(resolveUpdateLevel('0.3.0', '0.3.1', '0.2.0', 'silent'), 'silent');
  assert.equal(resolveUpdateLevel('0.3.0', '0.3.1', '0.2.0', 'force'), 'forced');

  // 版本底线优先于 policy：清单只想静默，但当前版本已低于最低支持
  assert.equal(resolveUpdateLevel('0.2.0', '0.3.1', '0.2.5', 'silent'), 'forced');
  assert.equal(resolveUpdateLevel('0.2.0', '0.3.1', '0.2.5', 'notice'), 'forced');

  // 底线留空不应把老客户端误判成强制
  assert.equal(resolveUpdateLevel('0.2.0', '0.3.1', '', 'notice'), 'optional');
  assert.equal(resolveUpdateLevel('0.2.0', '0.3.1', undefined, 'notice'), 'optional');

  // 清单版本落后于底线时没有可升级目标，强制无意义，按无更新处理
  assert.equal(resolveUpdateLevel('0.2.0', '0.2.0', '0.2.5', 'notice'), 'none');
});

test('update policy: unknown or missing policy falls back to notice', () => {
  assert.equal(normalizePolicy('force'), 'force');
  assert.equal(normalizePolicy('silent'), 'silent');
  assert.equal(normalizePolicy('notice'), 'notice');
  assert.equal(normalizePolicy('FORCE'), 'notice');
  assert.equal(normalizePolicy(undefined), 'notice');
  assert.equal(normalizePolicy('nonsense'), 'notice');
});

test('update policy: mirror payload carries level, forceHint and version floor', () => {
  const info = parseUpdatePayload(
    {
      version: '0.3.1',
      policy: 'force',
      minSupportedVersion: '0.2.5',
      forceHint: 'v0.3.1 更换了存档结构，旧版读不了新数据。',
      notes: '常规更新',
      assets: { windowsSetup: 'https://example.com/setup.exe' },
    },
    '0.2.0',
    'windows',
    'mirror'
  );

  assert.equal(info?.level, 'forced');
  assert.equal(info?.policy, 'force');
  assert.equal(info?.forceHint, 'v0.3.1 更换了存档结构，旧版读不了新数据。');
  assert.equal(info?.hasUpdate, true);
  assert.equal(info?.downloadUrl, 'https://example.com/setup.exe');
});

test('update policy: mirror payload without policy fields stays optional', () => {
  const info = parseUpdatePayload(
    { version: '0.3.1', notes: '旧清单没有策略字段' },
    '0.3.0',
    'web',
    'mirror'
  );

  assert.equal(info?.level, 'optional');
  assert.equal(info?.policy, 'notice');
  assert.equal(info?.forceHint, '');
});

test('update policy: version floor alone can force an otherwise quiet release', () => {
  const info = parseUpdatePayload(
    { version: '0.3.1', policy: 'silent', minSupportedVersion: '0.3.0' },
    '0.2.9',
    'android',
    'mirror'
  );

  assert.equal(info?.policy, 'silent');
  assert.equal(info?.level, 'forced');
});

test('update policy: github payload reads policy from a body comment', () => {
  assert.equal(readGitHubPolicy('普通更新'), 'notice');
  assert.equal(readGitHubPolicy('<!-- starlore:policy=force -->'), 'force');
  assert.equal(readGitHubPolicy('说明\n<!--starlore:policy=silent-->'), 'silent');
  assert.equal(readGitHubPolicy('<!-- starlore:policy=whatever -->'), 'notice');

  const info = parseUpdatePayload(
    {
      tag_name: 'v0.4.0',
      body: '紧急修复\n<!-- starlore:policy=force -->',
      html_url: 'https://github.com/whitegivecraig/Starlore/releases/tag/v0.4.0',
      assets: [{ name: 'Starlore-Android-arm64.apk', browser_download_url: 'https://gh/app.apk' }],
    },
    '0.3.0',
    'android',
    'github'
  );

  assert.equal(info?.level, 'forced');
  assert.equal(info?.policy, 'force');
  assert.equal(info?.downloadUrl, 'https://gh/app.apk');
});

test('update policy: github payload without the marker never forces', () => {
  const info = parseUpdatePayload(
    { tag_name: 'v0.4.0', body: '普通更新', html_url: 'https://gh/releases' },
    '0.3.0',
    'windows',
    'github'
  );

  assert.equal(info?.level, 'optional');
});

test('update policy: snooze suppresses the forced prompt for the given window', () => {
  const realNow = Date.now;
  const base = 1_700_000_000_000;
  try {
    Date.now = () => base;

    assert.equal(isUpdateSnoozed(), false);
    snoozeUpdate(24);
    assert.equal(isUpdateSnoozed(), true);

    // 窗口内仍然延后
    Date.now = () => base + 23 * 3600_000;
    assert.equal(isUpdateSnoozed(), true);

    // 过窗后恢复强提醒
    Date.now = () => base + 24 * 3600_000 + 1;
    assert.equal(isUpdateSnoozed(), false);
  } finally {
    Date.now = realNow;
    globalThis.localStorage.removeItem('starlore.updateSnoozeUntil');
  }
});

test('update policy: snooze survives a broken localStorage without throwing', () => {
  const realStore = globalThis.localStorage;
  try {
    globalThis.localStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    } as unknown as Storage;

    assert.doesNotThrow(() => snoozeUpdate(24));
    assert.equal(isUpdateSnoozed(), false);
  } finally {
    globalThis.localStorage = realStore;
  }
});

test('update policy: semver compare still handles prefixes and padding', () => {
  assert.equal(compareSemver('v0.3.0', '0.3.0'), 0);
  assert.equal(compareSemver('0.10.0', '0.9.9'), 1);
  assert.equal(compareSemver('0.3', '0.3.0'), 0);
});

test('update policy: CDN fallback builds a silent update with platform asset urls', () => {
  const android = parseCdnPackage({ version: '0.4.1' }, '0.4.0', 'android');
  assert.ok(android);
  assert.equal(android.latestVersion, '0.4.1');
  assert.equal(android.hasUpdate, true);
  assert.equal(android.level, 'silent');
  assert.equal(android.source, 'cdn');
  assert.equal(
    android.downloadUrl,
    'https://github.com/whitegivecraig/Starlore/releases/download/v0.4.1/Starlore-Android-arm64.apk'
  );

  const windows = parseCdnPackage({ version: 'v0.4.1' }, '0.4.0', 'windows');
  assert.equal(
    windows?.downloadUrl,
    'https://github.com/whitegivecraig/Starlore/releases/download/v0.4.1/Starlore-Setup-x64.exe'
  );
  assert.equal(
    buildReleaseAssetUrl('0.4.1', 'web'),
    'https://github.com/whitegivecraig/Starlore/releases/download/v0.4.1/starlore-v0.4.1-web.zip'
  );
});

test('update policy: CDN payload without a version is ignored', () => {
  assert.equal(parseCdnPackage({}, '0.4.0', 'android'), null);
  assert.equal(parseCdnPackage({ version: '   ' }, '0.4.0', 'android'), null);
  assert.equal(parseCdnPackage(null, '0.4.0', 'android'), null);
});
