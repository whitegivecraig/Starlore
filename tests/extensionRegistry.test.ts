import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExtensionInput } from '../src/utils/extensionRegistry.ts';

test('extensionRegistry: parses standard Starlore JSON', () => {
  const ext = parseExtensionInput(
    JSON.stringify({
      name: '测试插件',
      version: '1.2.0',
      permissions: ['vars:read', 'invalid:perm', 'directive:send'],
      html: '<div>OK</div>',
    })
  );
  assert.equal(ext.name, '测试插件');
  assert.equal(ext.version, '1.2.0');
  assert.deepEqual(ext.permissions, ['vars:read', 'directive:send']);
  assert.equal(ext.html, '<div>OK</div>');
});

test('extensionRegistry: adapts split template/style/script JSON with display_name', () => {
  const ext = parseExtensionInput(
    JSON.stringify({
      display_name: '酒馆适配卡片',
      template: '<div id="hp">100</div>',
      style: '.hp { color: red; }',
      script: 'console.log(1);',
    })
  );
  assert.equal(ext.name, '酒馆适配卡片');
  assert.match(ext.html, /<style>\s*\.hp \{ color: red; \}\s*<\/style>/);
  assert.match(ext.html, /<div id="hp">100<\/div>/);
  assert.match(ext.html, /<script>\s*console\.log\(1\);\s*<\/script>/);
});

test('extensionRegistry: imports single-file HTML and detects directive:send', () => {
  const ext = parseExtensionInput(
    '<title>行囊面板</title><button onclick="Starlore.sendDirective(\'打开背包\')">开</button>',
    'bag-widget.html'
  );
  assert.equal(ext.name, '行囊面板');
  assert.deepEqual(ext.permissions, [
    'vars:read',
    'vars:write',
    'session:read',
    'directive:send',
  ]);

  const unnamed = parseExtensionInput('<div>hello</div>', 'status-hud.htm');
  assert.equal(unnamed.name, 'status-hud');
  assert.deepEqual(unnamed.permissions, ['vars:read', 'vars:write', 'session:read']);
});

test('extensionRegistry: detects room:read from getRoomInfo/onRoomChange usage', () => {
  const ext = parseExtensionInput(
    '<title>房间状态卡</title><script>Starlore.onRoomChange(function(r){}); Starlore.getRoomInfo();</script>',
    'room-hud.html'
  );
  assert.ok(ext.permissions.includes('room:read'));

  const withoutRoom = parseExtensionInput(
    '<title>纯变量卡</title><script>Starlore.getVars();</script>',
    'vars-only.html'
  );
  assert.ok(!withoutRoom.permissions.includes('room:read'));
});

test('extensionRegistry: rejects empty or invalid input cleanly', () => {
  assert.throws(() => parseExtensionInput('   '));
  assert.throws(() => parseExtensionInput('not json or html'));
  assert.throws(() => parseExtensionInput('{"html":"<div>1</div>"}'));
});
