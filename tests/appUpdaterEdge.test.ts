import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildReleaseAssetUrl,
  checkForAppUpdate,
  compareSemver,
  getAppVersion,
  isUpdateSnoozed,
  markUpdateSeen,
  normalizePolicy,
  normalizeVersion,
  parseCdnPackage,
  parseUpdatePayload,
  readGitHubPolicy,
  resolveUpdateLevel,
  shouldAutoShowUpdate,
  snoozeUpdate,
} from '../src/utils/appUpdater.ts';

/**
 * appUpdater 边界矩阵。
 *
 * 更新器跑在「用户不一定联网、不一定有 localStorage、清单可能是三方手改的」环境里，
 * 任何一条路径抛未捕获异常都会让整个设置页白屏，所以这里重点压三类输入：
 * 1. 版本号字符串：多段、预发布、带 v、以及完全非法的垃圾；
 * 2. Release body 里的策略注释：大小写、空格、缺失、拼错；
 * 3. 网络与存储：403 限流、404、非 JSON 响应、超时、localStorage 不可用。
 *
 * 同名依赖的既有覆盖在 tests/updatePolicy.test.ts（策略语义主路径），本文件补齐边界。
 */

const SEEN_KEY = 'starlore.seenUpdateVersion';
const SNOOZE_KEY = 'starlore.updateSnoozeUntil';
const GITHUB_LATEST = 'https://api.github.com/repos/whitegivecraig/Starlore/releases/latest';
const CDN_PACKAGE = 'https://cdn.jsdelivr.net/gh/whitegivecraig/Starlore@main/package.json';

/* ── 测试替身 ─────────────────────────────────────────────── */

function installWorkingStorage(): Map<string, string> {
  const memo = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (key: string) => memo.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memo.set(key, String(value));
    },
    removeItem: (key: string) => {
      memo.delete(key);
    },
    clear: () => {
      memo.clear();
    },
    key: (index: number) => [...memo.keys()][index] ?? null,
    get length() {
      return memo.size;
    },
  } as unknown as Storage;
  return memo;
}

/** 模拟隐私模式 / 服务端渲染：localStorage 这个全局根本不存在 */
function removeStorage(): void {
  delete (globalThis as unknown as { localStorage?: Storage }).localStorage;
}

function installThrowingStorage(): void {
  globalThis.localStorage = {
    getItem: () => {
      throw new Error('QuotaExceededError: 读写被拦截');
    },
    setItem: () => {
      throw new Error('QuotaExceededError: 读写被拦截');
    },
    removeItem: () => {
      throw new Error('QuotaExceededError: 读写被拦截');
    },
    clear: () => {
      throw new Error('QuotaExceededError: 读写被拦截');
    },
    key: () => {
      throw new Error('QuotaExceededError: 读写被拦截');
    },
    get length(): number {
      throw new Error('QuotaExceededError: 读写被拦截');
    },
  } as unknown as Storage;
}

function withFixedClock<T>(now: number, run: () => T): T {
  const realNow = Date.now;
  Date.now = () => now;
  try {
    return run();
  } finally {
    Date.now = realNow;
  }
}

interface MockResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

const jsonResponse = (body: unknown, status = 200): MockResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

/** 非法 JSON 的响应体：res.ok 但 res.json() 抛 SyntaxError，模拟网关返回 HTML 错误页 */
const brokenJsonResponse = (status = 200): MockResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => {
    throw new SyntaxError('Unexpected token < in JSON at position 0');
  },
});

function stubFetch(handler: (url: string) => MockResponse | Promise<MockResponse>) {
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    return (await handler(url)) as unknown as Response;
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = realFetch;
    },
  };
}

/* ── 语义化版本比较 ───────────────────────────────────────── */

test('appUpdater: semver comparison pads the shorter side instead of string-comparing', () => {
  // 0.5.0.1 必须小于 0.5.1：第四段不能被忽略，也不能退化成字符串比较
  assert.equal(compareSemver('0.5.0.1', '0.5.1'), -1);
  assert.equal(compareSemver('0.5.1', '0.5.0.1'), 1);
  assert.equal(compareSemver('0.5.0.1', '0.5.0.1'), 0);

  // 段数不同时补 0，0.5 与 0.5.0 / 0.5.0.0 等价
  assert.equal(compareSemver('0.5', '0.5.0'), 0);
  assert.equal(compareSemver('0.5', '0.5.0.0'), 0);
  assert.equal(compareSemver('0.5.0.1', '0.5'), 1);

  // 每一段都按数值比较，9 < 10 不能被字典序判反
  assert.equal(compareSemver('0.5.9.9', '0.5.10'), -1);
  assert.equal(compareSemver('0.10.0', '0.9.9'), 1);
  // 前两段相同、后段决定顺序
  assert.equal(compareSemver('1.2.9', '1.2.10'), -1);
});

test('appUpdater: prerelease/build suffix is stripped, so -alpha.1 compares as its release', () => {
  // 预发布段被整段忽略：同一 base 版本视为相同，避免“永远有更新”的弹窗循环
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0'), 0);
  assert.equal(compareSemver('1.0.0', '1.0.0-alpha.1'), 0);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-beta.2'), 0);

  // 但 base 版本更高时预发布仍然算更新
  assert.equal(compareSemver('2.0.0-rc.1', '1.9.9'), 1);
  assert.equal(compareSemver('1.0.0-rc.1', '0.9.9'), 1);
  assert.equal(compareSemver('0.5.0-alpha.1', '0.5.1-alpha.1'), -1);

  // 落到档位上：当前 1.0.0，最新是 1.0.1-beta.1，仍应提示（可关闭）
  assert.equal(resolveUpdateLevel('1.0.0', '1.0.1-beta.1', '', 'notice'), 'optional');
  // 反过来，预发布客户端看到同版本正式版时不打扰
  assert.equal(resolveUpdateLevel('1.0.0-beta.3', '1.0.0', '', 'force'), 'none');

  assert.equal(normalizeVersion(' V1.2.3-beta.4 '), '1.2.3');
  // 构建元数据不在剥离范围内：不含点号时随最后一段被 parseInt 截断，结果仍然相等
  assert.equal(compareSemver('0.5.7+build', '0.5.7'), 0);
  assert.equal(normalizeVersion('0.5.7+build.9'), '0.5.7+build.9');
  // 已知粗糙处：`+build.9` 会被当成第四段 9，于是判为“更新”。
  // 本项目发布标签只写 vX.Y.Z，不会出现构建元数据，这里记录行为以免后续误当作等值。
  assert.equal(compareSemver('0.5.7+build.9', '0.5.7'), 1);
});

test('appUpdater: v prefix and surrounding whitespace are normalised before comparing', () => {
  assert.equal(compareSemver('v0.5.7', '0.5.7'), 0);
  assert.equal(compareSemver('V0.5.7', '0.5.7'), 0);
  assert.equal(compareSemver(' v0.10.0 ', '0.9.9'), 1);
  assert.equal(compareSemver('\tv0.5.7\n', '0.5.7'), 0);

  assert.equal(normalizeVersion('v0.5.7'), '0.5.7');
  assert.equal(normalizeVersion('V0.5.7'), '0.5.7');
  // 只有 v 的残片、空串、纯预发布段都要落到 0.0.0，不能返回空字符串再去 split
  assert.equal(normalizeVersion('v'), '0.0.0');
  assert.equal(normalizeVersion(''), '0.0.0');
  assert.equal(normalizeVersion('   '), '0.0.0');
  assert.equal(normalizeVersion('-alpha'), '0.0.0');
});

test('appUpdater: illegal version strings degrade to zero instead of producing NaN', () => {
  // 非数字段按 0 处理：脏清单不能把比较结果污染成 NaN（NaN 比较恒为 false，会静默吃掉更新）
  assert.equal(compareSemver('abc', '0.0.0'), 0);
  assert.equal(compareSemver('', '0.0.0'), 0);
  assert.equal(compareSemver('v', '0.0.0'), 0);
  assert.equal(compareSemver('x.y.z', '0.0.0'), 0);
  assert.equal(compareSemver('1.2.x', '1.2.0'), 0);
  assert.equal(compareSemver('1..2', '1.0.2'), 0);

  // 数值段即便溢出安全整数也仍按数值判大，不会变成 0
  assert.equal(compareSemver('99999999999999999999.0', '0.0.1'), 1);

  // 当前版本是垃圾时视为 0.0.0：有更高版本就该提示，而不是因为 NaN 永远沉默
  assert.equal(resolveUpdateLevel('garbage', '0.5.7', '', 'notice'), 'optional');
  assert.equal(resolveUpdateLevel('garbage', '0.5.7', '', 'silent'), 'silent');
  // 最新版本是垃圾时视为 0.0.0：不能把用户骗去“升级”
  assert.equal(resolveUpdateLevel('0.5.7', 'garbage', '', 'force'), 'none');
});

/* ── Release body 策略注释 ───────────────────────────────── */

test('appUpdater: policy marker tolerates case, spacing and multi-line bodies', () => {
  assert.equal(readGitHubPolicy('<!-- starlore:policy=silent -->'), 'silent');
  assert.equal(readGitHubPolicy('<!-- starlore:policy=notice -->'), 'notice');
  assert.equal(readGitHubPolicy('<!-- starlore:policy=force -->'), 'force');

  // 紧凑写法和大小写混写都出现在真实发布脚本里
  assert.equal(readGitHubPolicy('<!--starlore:policy=force-->'), 'force');
  assert.equal(readGitHubPolicy('<!-- STARLORE:POLICY=SILENT -->'), 'silent');
  assert.equal(readGitHubPolicy('<!-- Starlore:Policy=Force -->'), 'force');
  assert.equal(readGitHubPolicy('\n\n<!--   starlore:policy=notice   -->\n\n'), 'notice');
  assert.equal(readGitHubPolicy('<!--\n  starlore:policy=force\n-->'), 'force');
  assert.equal(readGitHubPolicy('更新说明\n\n<!-- starlore:policy=force -->\n\n正文继续'), 'force');
});

test('appUpdater: missing, misspelled or malformed markers fall back to notice (never force)', () => {
  // 缺失 → notice：GitHub 通道拿不到自定义字段时，宁可少推一次也不能误判强制
  assert.equal(readGitHubPolicy(''), 'notice');
  assert.equal(readGitHubPolicy('普通更新说明，没有任何标记'), 'notice');
  // 等号两侧有空格、缺右括号、值为空、拼错枚举，全部按 notice 兜底
  assert.equal(readGitHubPolicy('<!-- starlore:policy = force -->'), 'notice');
  assert.equal(readGitHubPolicy('<!-- starlore:policy=urgent -->'), 'notice');
  assert.equal(readGitHubPolicy('<!-- starlore:policy= -->'), 'notice');
  assert.equal(readGitHubPolicy('<!-- starlore:policy=force'), 'notice');
  assert.equal(readGitHubPolicy('starlore:policy=force'), 'notice');
  // 注释里包着别的标记时不能误读成 force
  assert.equal(readGitHubPolicy('<!-- starlore:minSupported=0.6.0 -->'), 'notice');
});

test('appUpdater: the first policy marker wins when the body repeats it', () => {
  // 发布脚本只写一条；出现多条说明有人手改过，按第一条（发布时写入的）执行
  assert.equal(
    readGitHubPolicy('<!-- starlore:policy=silent -->\n正文\n<!-- starlore:policy=force -->'),
    'silent'
  );
  assert.equal(
    readGitHubPolicy('<!-- starlore:policy=force -->\n正文\n<!-- starlore:policy=silent -->'),
    'force'
  );
});

test('appUpdater: normalizePolicy only accepts the three known values', () => {
  assert.equal(normalizePolicy('silent'), 'silent');
  assert.equal(normalizePolicy('notice'), 'notice');
  assert.equal(normalizePolicy('force'), 'force');
  for (const dirty of ['FORCE', 'Force', ' forced', 'true', 1, null, undefined, {}, []]) {
    assert.equal(normalizePolicy(dirty), 'notice');
  }
});

/* ── 清单解析 ─────────────────────────────────────────────── */

test('appUpdater: mirror manifest maps downloadable urls per platform with safe fallbacks', () => {
  const windows = parseUpdatePayload(
    {
      version: 'v0.6.0',
      policy: 'force',
      forceHint: '存档结构变更',
      notes: '常规更新',
      assets: {
        windowsSetup: 'https://mirror/setup.exe',
        windowsExe: 'https://mirror/portable.exe',
        androidApk: 'https://mirror/app.apk',
        webUrl: 'https://mirror/web.zip',
      },
    },
    '0.5.7',
    'windows',
    'mirror'
  );
  assert.equal(windows?.latestVersion, '0.6.0');
  assert.equal(windows?.downloadUrl, 'https://mirror/setup.exe', '安装包优先于免安装版');
  assert.equal(windows?.level, 'forced');
  assert.equal(windows?.forceHint, '存档结构变更');
  assert.equal(windows?.notes, '常规更新');

  const portableOnly = parseUpdatePayload(
    { version: '0.6.0', assets: { windowsExe: 'https://mirror/portable.exe' } },
    '0.5.7',
    'windows',
    'mirror'
  );
  assert.equal(portableOnly?.downloadUrl, 'https://mirror/portable.exe');

  const android = parseUpdatePayload(
    { version: '0.6.0', assets: { androidApk: 'https://mirror/app.apk' } },
    '0.5.7',
    'android',
    'mirror'
  );
  assert.equal(android?.downloadUrl, 'https://mirror/app.apk');

  const web = parseUpdatePayload(
    { version: '0.6.0', assets: { webUrl: 'https://mirror/web.zip' } },
    '0.5.7',
    'web',
    'mirror'
  );
  assert.equal(web?.downloadUrl, 'https://mirror/web.zip');

  // assets 缺失 / 类型坏了 / 平台产物没配：回落到 release 页，不要让 downloadUrl 变成 undefined
  for (const assets of [undefined, null, 'oops', 42, [], {}, { windowsSetup: 42 }]) {
    const info = parseUpdatePayload({ version: '0.6.0', assets }, '0.5.7', 'windows', 'mirror');
    assert.equal(info?.downloadUrl, 'https://github.com/whitegivecraig/Starlore/releases/latest');
  }
});

test('appUpdater: mirror manifest tolerates dirty policy and version-floor fields', () => {
  const dirty = parseUpdatePayload(
    { version: '0.6.0', policy: 'FORCE', minSupportedVersion: 0.5, notes: 42, forceHint: null },
    '0.5.7',
    'windows',
    'mirror'
  );
  assert.equal(dirty?.policy, 'notice', '大小写拼错的策略不能被当成强制');
  assert.equal(dirty?.level, 'optional');
  assert.equal(dirty?.notes, '', '非字符串的说明退化成空串');
  assert.equal(dirty?.forceHint, '');

  // 版本底线必须是字符串；给数字就当没填，否则老客户端会被莫名其妙强制
  const numericFloor = parseUpdatePayload(
    { version: '0.6.0', policy: 'silent', minSupportedVersion: 0.5 },
    '0.4.0',
    'web',
    'mirror'
  );
  assert.equal(numericFloor?.level, 'silent');

  // 清单版本等于或低于当前版本：没有可装的包，任何策略都不该弹
  const sameVersion = parseUpdatePayload({ version: '0.5.7', policy: 'force' }, '0.5.7', 'web', 'mirror');
  assert.equal(sameVersion?.hasUpdate, false);
  assert.equal(sameVersion?.level, 'none');

  const older = parseUpdatePayload({ version: '0.5.6', policy: 'force' }, '0.5.7', 'web', 'mirror');
  assert.equal(older?.hasUpdate, false);
  assert.equal(older?.level, 'none');

  const badReleaseUrl = parseUpdatePayload({ version: '0.6.0', releaseUrl: '' }, '0.5.7', 'web', 'mirror');
  assert.equal(badReleaseUrl?.releaseUrl, 'https://github.com/whitegivecraig/Starlore/releases/latest');
});

test('appUpdater: github payload picks the right asset and reads policy from body', () => {
  const payload = {
    tag_name: 'v0.6.0',
    html_url: 'https://github.com/whitegivecraig/Starlore/releases/tag/v0.6.0',
    body: '紧急修复\n<!-- starlore:policy=force -->',
    assets: [
      { name: 'Starlore-Portable-x64.exe', browser_download_url: 'https://gh/portable.exe' },
      { name: 'Starlore-Setup-x64.exe', browser_download_url: 'https://gh/setup.exe' },
      { name: 'Starlore-Android-arm64.apk', browser_download_url: 'https://gh/app.apk' },
      { name: 'starlore-v0.6.0-web.zip', browser_download_url: 'https://gh/web.zip' },
    ],
  };

  const windows = parseUpdatePayload(payload, '0.5.7', 'windows', 'github');
  assert.equal(windows?.latestVersion, '0.6.0');
  assert.equal(windows?.downloadUrl, 'https://gh/setup.exe', '安装包优先于免安装版');
  assert.equal(windows?.level, 'forced');
  assert.equal(windows?.policy, 'force');
  assert.equal(windows?.notes, payload.body, 'GitHub 的 release body 原样作为发布说明');

  const android = parseUpdatePayload(payload, '0.5.7', 'android', 'github');
  assert.equal(android?.downloadUrl, 'https://gh/app.apk');

  // Web 端没有直链产物约定，回落到 release 页
  const web = parseUpdatePayload(payload, '0.5.7', 'web', 'github');
  assert.equal(web?.downloadUrl, payload.html_url);

  // 只有免安装版时也要能选中
  const portableOnly = parseUpdatePayload(
    { tag_name: 'v0.6.0', assets: [{ name: 'Starlore-Portable-x64.exe', browser_download_url: 'https://gh/p.exe' }] },
    '0.5.7',
    'windows',
    'github'
  );
  assert.equal(portableOnly?.downloadUrl, 'https://gh/p.exe');
});

test('appUpdater: github payload survives malformed assets and missing fields', () => {
  // assets 里混入 null / 数字 / 缺 url / 非数组，都不能抛异常。
  // 注意：第一个「名字匹配但没有下载地址」的产物会遮住后面合法的同后缀产物，
  // 于是 downloadUrl 回落到 release 页 —— 宁可让用户多点一次，也不能给个空链接。
  const shadowed = parseUpdatePayload(
    {
      tag_name: 'v0.6.0',
      assets: [
        null,
        42,
        'oops',
        { name: 5, browser_download_url: 'https://gh/wrong.apk' },
        { name: 'app.apk' },
        { name: 'Starlore-Android-arm64.apk', browser_download_url: 'https://gh/app.apk' },
      ],
    },
    '0.5.7',
    'android',
    'github'
  );
  assert.equal(shadowed?.downloadUrl, 'https://github.com/whitegivecraig/Starlore/releases/latest');
  assert.equal(shadowed?.policy, 'notice', '没有 body 标记时按 notice');
  assert.equal(shadowed?.notes, '');

  // 去掉这条半残产物后，正常产物能被选中
  const clean = parseUpdatePayload(
    {
      tag_name: 'v0.6.0',
      assets: [null, 42, 'oops', { name: 5 }, { name: 'Starlore-Android-arm64.apk', browser_download_url: 'https://gh/app.apk' }],
    },
    '0.5.7',
    'android',
    'github'
  );
  assert.equal(clean?.downloadUrl, 'https://gh/app.apk');

  const nonStringBody = parseUpdatePayload({ tag_name: 'v0.6.0', body: 42, assets: [] }, '0.5.7', 'windows', 'github');
  assert.equal(nonStringBody?.policy, 'notice');
  assert.equal(nonStringBody?.notes, '');

  const noUrl = parseUpdatePayload({ tag_name: 'v0.6.0', assets: 'oops' }, '0.5.7', 'windows', 'github');
  assert.equal(noUrl?.releaseUrl, 'https://github.com/whitegivecraig/Starlore/releases/latest');
  assert.equal(noUrl?.downloadUrl, 'https://github.com/whitegivecraig/Starlore/releases/latest');
});

test('appUpdater: payloads that are not update manifests return null instead of throwing', () => {
  for (const raw of [null, undefined, 'oops', 42, true, [], {}, { version: 1.2 }, { tag_name: 5 }, { name: 'x' }]) {
    assert.equal(parseUpdatePayload(raw, '0.5.7', 'windows', 'mirror'), null);
  }
  // CDN 兜底清单同样只认字符串版本号
  for (const raw of [null, 'oops', 42, {}, { version: '' }, { version: '   ' }, { version: 6 }]) {
    assert.equal(parseCdnPackage(raw, '0.5.7', 'web'), null);
  }

  const cdn = parseCdnPackage({ version: 'v0.6.0' }, '0.5.7', 'windows');
  assert.equal(cdn?.latestVersion, '0.6.0');
  assert.equal(cdn?.policy, 'silent', 'CDN 只有版本号，必须静默，不能凭空弹窗');
  assert.equal(cdn?.source, 'cdn');
  assert.equal(cdn?.downloadUrl, buildReleaseAssetUrl('0.6.0', 'windows'));
});

test('appUpdater: getAppVersion falls back when the build-time constant is absent', () => {
  const holder = globalThis as unknown as { __APP_VERSION__?: string };
  delete holder.__APP_VERSION__;
  assert.equal(getAppVersion(), '0.2.0');

  holder.__APP_VERSION__ = '9.9.9';
  assert.equal(getAppVersion(), '9.9.9');

  holder.__APP_VERSION__ = '';
  assert.equal(getAppVersion(), '0.2.0', '空串也走兜底，不能让“当前版本”变成空');

  delete holder.__APP_VERSION__;
});

/* ── 网络异常降级 ─────────────────────────────────────────── */

test('appUpdater: HTTP 403 rate limit falls through to the CDN manifest', async () => {
  const fetchStub = stubFetch((url) => {
    if (url === GITHUB_LATEST) return jsonResponse({ message: 'API rate limit exceeded' }, 403);
    if (url === CDN_PACKAGE) return jsonResponse({ version: '0.6.0' });
    throw new Error(`不应请求 ${url}`);
  });
  try {
    const info = await checkForAppUpdate({ currentVersion: '0.5.7' });
    assert.equal(info?.source, 'cdn');
    assert.equal(info?.latestVersion, '0.6.0');
    assert.equal(info?.level, 'silent', '限流降级只能静默，不能把用户按在强制升级页');
    assert.deepEqual(fetchStub.calls, [GITHUB_LATEST, CDN_PACKAGE]);
  } finally {
    fetchStub.restore();
  }
});

test('appUpdater: 404 on every channel resolves to null without throwing', async () => {
  const fetchStub = stubFetch(() => jsonResponse({ message: 'Not Found' }, 404));
  try {
    await assert.doesNotReject(async () => {
      assert.equal(await checkForAppUpdate({ currentVersion: '0.5.7' }), null);
    });
    assert.deepEqual(fetchStub.calls, [GITHUB_LATEST, CDN_PACKAGE]);
  } finally {
    fetchStub.restore();
  }
});

test('appUpdater: non-JSON response body (gateway HTML) degrades quietly', async () => {
  const fetchStub = stubFetch(() => brokenJsonResponse());
  try {
    // res.json() 抛 SyntaxError 必须被吞掉，否则设置页会在打开时白屏
    await assert.doesNotReject(async () => {
      assert.equal(await checkForAppUpdate({ currentVersion: '0.5.7' }), null);
    });
  } finally {
    fetchStub.restore();
  }

  // 镜像站返回 HTML 错误页时，要能继续走 GitHub
  const mirrorStub = stubFetch((url) => {
    if (url.includes('mirror')) return brokenJsonResponse(200);
    return jsonResponse({ tag_name: 'v0.6.0', body: '<!-- starlore:policy=notice -->', assets: [] });
  });
  try {
    const info = await checkForAppUpdate({ currentVersion: '0.5.7', mirrorUrl: 'https://mirror.example/v.json' });
    assert.equal(info?.source, 'github');
    assert.equal(info?.latestVersion, '0.6.0');
  } finally {
    mirrorStub.restore();
  }
});

test('appUpdater: request timeout is treated as an unreachable channel', async () => {
  // AbortSignal.timeout 触发的 DOMException 在 fetch 层面 reject；不能被当成致命错误
  const fetchStub = stubFetch((url) => {
    if (url === GITHUB_LATEST) {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }
    if (url === CDN_PACKAGE) return jsonResponse({ version: '0.6.0' });
    throw new Error(`不应请求 ${url}`);
  });
  try {
    const info = await checkForAppUpdate({ currentVersion: '0.5.7' });
    assert.equal(info?.source, 'cdn');
    assert.equal(info?.latestVersion, '0.6.0');
  } finally {
    fetchStub.restore();
  }

  // 两个通道都超时：返回 null，由界面提示手动前往 Releases
  const allTimeout = stubFetch(() => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  });
  try {
    await assert.doesNotReject(async () => {
      assert.equal(await checkForAppUpdate({ currentVersion: '0.5.7' }), null);
    });
  } finally {
    allTimeout.restore();
  }
});

test('appUpdater: mirror manifest wins, and an unusable mirror falls back to github', async () => {
  const mirrorStub = stubFetch((url) => {
    if (url.includes('mirror')) return jsonResponse({ version: '0.6.0', policy: 'force', forceHint: '存档结构变更' });
    throw new Error(`不应请求 ${url}`);
  });
  try {
    const info = await checkForAppUpdate({
      currentVersion: '0.5.7',
      mirrorUrl: '  https://mirror.example/v.json  ',
    });
    assert.equal(info?.source, 'mirror');
    assert.equal(info?.level, 'forced');
    assert.equal(info?.forceHint, '存档结构变更');
    assert.deepEqual(mirrorStub.calls, ['https://mirror.example/v.json'], '镜像站可用时不该再打 GitHub');
  } finally {
    mirrorStub.restore();
  }

  // 镜像站返回了 JSON 但不是更新清单（没有 version）：继续回退
  const fallbackStub = stubFetch((url) => {
    if (url.includes('mirror')) return jsonResponse({ note: '不是清单' });
    return jsonResponse({ tag_name: 'v0.6.0', assets: [] });
  });
  try {
    const info = await checkForAppUpdate({ currentVersion: '0.5.7', mirrorUrl: 'https://mirror.example/v.json' });
    assert.equal(info?.source, 'github');
    assert.equal(info?.level, 'optional');
  } finally {
    fallbackStub.restore();
  }
});

/* ── localStorage 不可用 ─────────────────────────────────── */

test('appUpdater: every localStorage helper survives a missing storage global', () => {
  removeStorage();

  // 读不到“已看过”的记录时默认可弹一次，而不是因为异常把提示永远藏起来
  assert.equal(shouldAutoShowUpdate('0.5.7'), true);
  assert.equal(isUpdateSnoozed(), false);

  // 写失败也不能抛：用户点“稍后提醒”时崩溃比不记住更糟
  assert.doesNotThrow(() => markUpdateSeen('0.5.7'));
  assert.doesNotThrow(() => snoozeUpdate(24));
  assert.equal(isUpdateSnoozed(), false);
});

test('appUpdater: every localStorage helper survives a storage that throws', () => {
  installThrowingStorage();

  assert.equal(shouldAutoShowUpdate('0.5.7'), true);
  assert.equal(isUpdateSnoozed(), false);
  assert.doesNotThrow(() => markUpdateSeen('0.5.7'));
  assert.doesNotThrow(() => snoozeUpdate(24));
  assert.equal(isUpdateSnoozed(), false);

  removeStorage();
});

/* ── 忽略版本 / 跳过提示 ─────────────────────────────────── */

test('appUpdater: seen version suppresses the prompt for the same version only', () => {
  const memo = installWorkingStorage();
  try {
    assert.equal(shouldAutoShowUpdate('0.5.7'), true, '没有记录时首检应弹一次');

    // 写入时统一归一化：带 v 和预发布后缀的版本落库为纯三/四段
    markUpdateSeen('v0.5.7-beta.1');
    assert.equal(memo.get(SEEN_KEY), '0.5.7');

    assert.equal(shouldAutoShowUpdate('0.5.7'), false, '同一版本不再打扰');
    assert.equal(shouldAutoShowUpdate('0.5.7-beta.9'), false, '同版本的其他预发布构建同样不打扰');
    assert.equal(shouldAutoShowUpdate('0.5.8'), true, '新版本仍要提示');
    assert.equal(shouldAutoShowUpdate('0.5.6'), false, '用户回退到旧版本时不该弹“更新”');

    // 记录被写坏（旧版本、手改、清空失败）时按“没看过”处理，宁可多弹一次
    memo.set(SEEN_KEY, '不是版本号');
    assert.equal(shouldAutoShowUpdate('0.5.7'), true);
    memo.set(SEEN_KEY, '');
    assert.equal(shouldAutoShowUpdate('0.5.7'), true);

    // 四段版本号的忽略记录同样生效
    markUpdateSeen('0.5.0.1');
    assert.equal(shouldAutoShowUpdate('0.5.0.1'), false);
    assert.equal(shouldAutoShowUpdate('0.5.1'), true);
  } finally {
    removeStorage();
  }
});

test('appUpdater: snooze window is boundary-exact and tolerates a corrupted timestamp', () => {
  const memo = installWorkingStorage();
  const base = 1_700_000_000_000;
  try {
    withFixedClock(base, () => {
      assert.equal(isUpdateSnoozed(), false);
      snoozeUpdate(24);
      assert.equal(Number(memo.get(SNOOZE_KEY)), base + 24 * 3600_000);
      assert.equal(isUpdateSnoozed(), true);
    });

    // 窗口内最后 1ms 仍然延后
    withFixedClock(base + 24 * 3600_000 - 1, () => {
      assert.equal(isUpdateSnoozed(), true);
    });

    // 到点即恢复强制提醒
    withFixedClock(base + 24 * 3600_000, () => {
      assert.equal(isUpdateSnoozed(), false);
    });

    // hours = 0 表示立刻失效，不能变成“永久跳过”
    withFixedClock(base, () => {
      snoozeUpdate(0);
      assert.equal(isUpdateSnoozed(), false);
    });

    // 记录是垃圾 / 负数 / Infinity 时一律视为没有延后
    for (const dirty of ['abc', '', '-1', 'Infinity', 'NaN']) {
      memo.set(SNOOZE_KEY, dirty);
      withFixedClock(base, () => {
        assert.equal(isUpdateSnoozed(), false, `脏值 ${JSON.stringify(dirty)} 不应延后提醒`);
      });
    }

    // 未来的合法时间戳才延后
    memo.set(SNOOZE_KEY, String(base + 1000));
    withFixedClock(base, () => {
      assert.equal(isUpdateSnoozed(), true);
    });
  } finally {
    removeStorage();
  }
});