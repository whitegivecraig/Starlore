import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_UI_SKINS,
  buildCustomUiCss,
  normalizeThemeTokens,
  parseCustomUiInput,
} from '../src/utils/uiSkins.ts';

test('uiSkins: ships at least 3 distinct built-in schemes (including 2 new skins)', () => {
  const ids = BUILTIN_UI_SKINS.map((s) => s.id);
  assert.ok(ids.includes('default'));
  assert.ok(ids.includes('parchment'));
  assert.ok(ids.includes('sakura'));
});

test('uiSkins: parses JSON theme pack and blocks unsafe CSS expressions', () => {
  const parsed = parseCustomUiInput(
    JSON.stringify({
      name: '赛博蓝',
      baseTheme: 'dark',
      tokens: {
        '--bg-surface': '#071322',
        accent: '#06b6d4',
        'bad;key': '#000',
      },
      customCss: '.chat { background: expression(alert(1)); }',
    })
  );
  assert.equal(parsed.name, '赛博蓝');
  assert.equal(parsed.tokens?.['--bg-surface'], '#071322');
  assert.equal(parsed.tokens?.['--accent'], '#06b6d4');
  assert.equal(parsed.tokens?.['bad;key'], undefined);
  assert.doesNotMatch(parsed.customCss ?? '', /expression\s*\(/i);

  const css = buildCustomUiCss(parsed);
  assert.match(css, /:root\[data-ui-skin="custom"\]/);
  assert.match(css, /--bg-surface: #071322 !important;/);
});

test('uiSkins: parses bare CSS variables or CSS file directly', () => {
  const bare = parseCustomUiInput('--bg-surface: #121212;\n--accent: #ff5500;', 'my-ui.css');
  assert.equal(bare.name, 'my-ui');
  assert.match(bare.customCss ?? '', /^:root \{/);

  const tokens = normalizeThemeTokens({ '--accent': 'javascript:alert(1)' });
  assert.doesNotMatch(tokens['--accent'] ?? '', /javascript:/i);
});
