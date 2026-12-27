import assert from 'node:assert/strict';
import test from 'node:test';
import type { StarloreExtension } from '../src/types/index.ts';
import {
  EXTENSION_HTML_WARN_BYTES,
  lintExtension,
  lintModPack,
} from '../src/utils/packLinter.ts';
import { precheckStarlorePack } from '../src/utils/packPrecheck.ts';
import { adaptForeignPackText } from '../src/utils/packAdapters.ts';
import type { StarlorePack } from '../src/utils/starlorePack.ts';

function makeExt(overrides: Partial<StarloreExtension> = {}): StarloreExtension {
  return {
    id: 'ext-1',
    name: '测试扩展',
    version: '1.0.0',
    description: 'desc',
    mount: 'side-panel',
    enabled: true,
    permissions: ['vars:read'],
    html: '<div>OK</div><script>const v = Starlore.getVars(); console.log(v);</script>',
    updatedAt: 1700000000000,
    ...overrides,
  };
}

test('clean read-only and read-write extensions produce 0 issues', () => {
  const readOnly = makeExt({
    permissions: ['vars:read'],
    html: `
      <div id="box"></div>
      <script>
        function render(vars) {
          document.getElementById('box').textContent = String(vars.hp ?? 0);
        }
        render(Starlore.getVars());
        Starlore.onVarsChange(render);
      </script>
    `,
  });
  assert.deepEqual(lintExtension(readOnly), []);

  const readWrite = makeExt({
    id: 'ext-rw',
    permissions: ['vars:read', 'vars:write', 'directive:send'],
    html: `
      <button id="btn">+1</button>
      <script>
        document.getElementById('btn').onclick = () => {
          const cur = Number(Starlore.getVars().hp || 0);
          Starlore.setVar('hp', cur + 1);
          Starlore.sendDirective('使用了治疗药水');
        };
      </script>
    `,
  });
  assert.deepEqual(lintExtension(readWrite), []);
});

test('flags empty extension html as error', () => {
  const issues = lintExtension(makeExt({ html: '   ' }));
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'error');
  assert.equal(issues[0].targetType, 'extension');
});

test('detects sandbox-forbidden prompt / alert / confirm calls', () => {
  const issues = lintExtension(
    makeExt({
      html: `
        <button onclick="confirm('删除？')">删</button>
        <script>
          const v = Starlore.getVars();
          const name = prompt('输入名字');
          window.alert(name + v);
        </script>
      `,
    })
  );
  const modal = issues.filter((i) => /prompt\(\)|alert\(\)|confirm\(\)/.test(i.message));
  assert.equal(modal.length, 1);
  assert.equal(modal[0].severity, 'error');
  assert.equal(modal[0].targetType, 'extension');
  assert.match(modal[0].message, /confirm\(\)/);
  assert.match(modal[0].message, /prompt\(\)/);
  assert.match(modal[0].message, /alert\(\)/);
});

test('does not false-positive on comments, method calls, or custom function confirm()', () => {
  const issues = lintExtension(
    makeExt({
      html: `
        <script>
          // prompt('commented out')
          /* alert('block comment') */
          function confirm(msg) { return Boolean(msg); }
          const modal = { confirm: () => true };
          modal.confirm();
          const v = Starlore.getVars();
          console.log(v);
        </script>
      `,
    })
  );
  assert.deepEqual(issues, []);
});

test('detects sync API misuse: .then() and await on getVars() / getVariables()', () => {
  const issues = lintExtension(
    makeExt({
      html: `
        <script>
          async function load() {
            Starlore.getVars().then((v) => console.log(v));
            getVariables().catch(() => {});
            const w = await Starlore.getWorldState();
            return w;
          }
        </script>
      `,
    })
  );
  const thenErrors = issues.filter(
    (i) => i.severity === 'error' && i.message.includes('当 Promise 用')
  );
  assert.equal(thenErrors.length, 2);
  assert.ok(thenErrors.some((i) => i.message.includes('getVars()')));
  assert.ok(thenErrors.some((i) => i.message.includes('getVariables()')));

  const awaitWarns = issues.filter(
    (i) => i.severity === 'warn' && i.message.includes('使用了 await')
  );
  assert.equal(awaitWarns.length, 1);
  assert.match(awaitWarns[0].message, /getWorldState\(\)/);
});

test('detects external CDN / URL references and network calls', () => {
  const cdnScript = lintExtension(
    makeExt({
      html: `
        <script src="https://cdn.example.com/lib.js"></script>
        <img src="https://img.example.com/a.png" />
        <script>const v = Starlore.getVars(); fetch('https://api.example.com/x', { body: v });</script>
      `,
    })
  );
  const extRef = cdnScript.find((i) => i.message.includes('外部资源'));
  assert.ok(extRef);
  assert.equal(extRef.severity, 'error');
  assert.match(extRef.message, /cdn\.example\.com/);

  const netWarn = cdnScript.find((i) => i.message.includes('网络请求'));
  assert.ok(netWarn);
  assert.equal(netWarn.severity, 'warn');

  const externalImgOnly = lintExtension(
    makeExt({
      html: `
        <img src="https://img.example.com/bg.png" />
        <script>console.log(Starlore.getVars());</script>
      `,
    })
  );
  const imgWarn = externalImgOnly.find((i) => i.message.includes('外部资源'));
  assert.ok(imgWarn);
  assert.equal(imgWarn.severity, 'warn');
});

test('warns on over-privileged write permissions and undeclared write calls', () => {
  const overPriv = lintExtension(
    makeExt({
      permissions: ['vars:read', 'vars:write', 'directive:send'],
      html: '<div>setVar sendDirective only in html</div><script>console.log(Starlore.getVars());</script>',
    })
  );
  const writeWarns = overPriv.filter((i) => i.severity === 'warn' && i.message.includes('声明了'));
  assert.equal(writeWarns.length, 2);
  assert.ok(writeWarns.some((i) => i.message.includes('vars:write')));
  assert.ok(writeWarns.some((i) => i.message.includes('directive:send')));

  const undeclared = lintExtension(
    makeExt({
      permissions: ['vars:read'],
      html: '<script>Starlore.getVars(); Starlore.setVar("a", 1);</script>',
    })
  );
  assert.ok(undeclared.some((i) => i.severity === 'warn' && i.message.includes('未声明 vars:write')));

  const dynamicAccess = lintExtension(
    makeExt({
      permissions: ['vars:write'],
      html: '<script>const fn = Starlore["setVar"]; fn("a", 1);</script>',
    })
  );
  assert.equal(
    dynamicAccess.filter((i) => i.message.includes('声明了')).length,
    0,
    'dynamic Starlore[...] access should skip over-privilege warning'
  );
});

test('warns when extension HTML exceeds 64KB UTF-8 bytes', () => {
  const padding = '中'.repeat(Math.ceil((EXTENSION_HTML_WARN_BYTES + 100) / 3));
  const issues = lintExtension(
    makeExt({
      html: `<div>${padding}</div><script>Starlore.getVars();</script>`,
    })
  );
  const sizeWarn = issues.find((i) => i.message.includes('体积较大'));
  assert.ok(sizeWarn);
  assert.equal(sizeWarn.severity, 'warn');
});

test('lintModPack integrates extensions and precheckStarlorePack summarizes permissions', () => {
  const badExt = makeExt({
    id: 'ext-bad',
    name: '坏扩展',
    permissions: ['vars:read', 'vars:write'],
    html: '<script>Starlore.getVars().then(() => prompt("x"));</script>',
  });

  const direct = lintModPack({ extensions: [badExt] });
  assert.ok(direct.length >= 3);
  assert.ok(direct.every((i) => i.targetType === 'extension' && i.targetId === 'ext-bad'));

  const pack: StarlorePack = {
    format: 'starlorepack',
    schemaVersion: 1,
    createdAt: 1700000000000,
    name: '预检包',
    mediaPool: {},
    characters: [],
    worldbooks: [],
    textRules: [],
    extensions: [badExt],
  };
  const precheck = precheckStarlorePack(pack);
  assert.ok(precheck.errors >= 2);
  assert.ok(precheck.warns >= 1);
  assert.equal(precheck.extensionNotices.length, 1);
  assert.equal(precheck.extensionNotices[0].risky, true);
  assert.ok(precheck.extensionNotices[0].labels.some((l) => l.includes('可写入')));

  // Foreign Tavern card JSON adapts via packAdapters and runs through precheck
  const adapted = adaptForeignPackText(
    JSON.stringify({
      spec: 'chara_card_v2',
      data: { name: '凛', first_mes: '你好 {{getvar::missing_var}}' },
    }),
    '凛'
  );
  assert.ok(adapted);
  const foreignPrecheck = precheckStarlorePack(adapted.pack);
  assert.ok(foreignPrecheck.issues.some((i) => i.message.includes('missing_var')));
});
