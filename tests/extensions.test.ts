import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUILTIN_SAMPLE_EXTENSIONS,
  exportExtensionJson,
  hasExtensionPermission,
  parseExtensionJson,
} from '../src/utils/extensionRegistry.ts';

test('extensionRegistry: parses valid extension JSON and filters unknown permissions', () => {
  const ext = parseExtensionJson(
    JSON.stringify({
      name: '状态面板',
      version: '1.2.0',
      description: '测试扩展',
      permissions: ['vars:read', 'session:read', 'admin:root'],
      html: '<div>OK</div>',
    })
  );
  assert.equal(ext.name, '状态面板');
  assert.equal(ext.version, '1.2.0');
  assert.deepEqual(ext.permissions, ['vars:read', 'session:read']);
  assert.equal(hasExtensionPermission(ext.permissions, 'vars:read'), true);
  assert.equal(hasExtensionPermission(ext.permissions, 'vars:write'), false);

  const exported = exportExtensionJson(ext);
  const roundTrip = parseExtensionJson(exported);
  assert.equal(roundTrip.id, ext.id);
  assert.equal(roundTrip.html, '<div>OK</div>');
});

test('extensionRegistry: rejects invalid JSON or missing required fields', () => {
  assert.throws(() => parseExtensionJson('{invalid'), /合法的 JSON/);
  assert.throws(() => parseExtensionJson('{"html":"<p/>"}'), /缺少 name/);
  assert.throws(() => parseExtensionJson('{"name":"test"}'), /缺少 html/);
});

test('extensionRegistry: built-in sample extensions are valid and non-empty', () => {
  assert.ok(BUILTIN_SAMPLE_EXTENSIONS.length >= 1);
  for (const ext of BUILTIN_SAMPLE_EXTENSIONS) {
    assert.ok(ext.name.length > 0);
    assert.ok(ext.html.includes('window.Starlore'));
    assert.ok(hasExtensionPermission(ext.permissions, 'vars:read'));
  }
});
