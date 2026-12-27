import assert from 'node:assert/strict';
import test from 'node:test';
import {
  __resetExtKvMemoryForTests,
  EXTENSION_KV_MAX_BYTES,
  ExtensionKvQuotaError,
  extKvClear,
  extKvDelete,
  extKvGet,
  extKvListKeys,
  extKvSet,
  extKvUsageBytes,
} from '../src/utils/extensionKv.ts';
import {
  describePermissionV2,
  diffExtensionPermissions,
  getExtensionSlots,
  isValidPermissionV2,
  isVarWriteAllowed,
  normalizeExtensionManifest,
} from '../src/utils/extensionManifestV2.ts';
import { exportExtensionJson, parseExtensionInput } from '../src/utils/extensionRegistry.ts';
import {
  __clearExtensionBusForTests,
  BRIDGE_API_SPEC,
  BRIDGE_PROTO_V2,
  buildBridgePerms,
  buildBridgeReplyV2,
  buildBridgeScript,
  createDirectiveRateLimiter,
  DIRECTIVE_MIN_INTERVAL_MS,
  interpretFrameMessage,
  publishExtensionBusEvent,
  subscribeExtensionBusEvent,
} from '../src/utils/sandboxBridge.ts';
import { eventBus } from '../src/utils/eventBus.ts';

function stripScriptTags(htmlScript: string): string {
  return htmlScript.replace(/^\s*<script[^>]*>/i, '').replace(/<\/script>\s*$/i, '');
}

test('manifestV2: v1→v2 auto-upgrade expands session:read to world:read + cast:read', () => {
  const v2 = normalizeExtensionManifest({
    id: 'legacy-1',
    name: '老扩展',
    version: '1.0.0',
    description: 'v1 ext',
    mount: 'side-panel',
    enabled: true,
    permissions: ['vars:read', 'session:read'],
    html: '<div>ok</div>',
    updatedAt: 1,
  });
  assert.equal(v2.manifestVersion, 2);
  assert.ok(v2.permissions.includes('world:read'));
  assert.ok(v2.permissions.includes('cast:read'));
  assert.deepEqual(getExtensionSlots(v2), ['side-panel']);

  // v2 manifest keeps fine-grained permissions without auto-expansion
  const strictV2 = normalizeExtensionManifest({
    manifestVersion: 2,
    id: 'modern-1',
    name: '新扩展',
    version: '2.0.0',
    description: 'v2 ext',
    slots: ['composer-bar', 'message-footer'],
    permissions: ['vars:read', 'session:read', 'vars:write:rpg.', 'storage:read', 'invalid:x'],
    html: '<div>ok</div>',
  });
  assert.equal(strictV2.manifestVersion, 2);
  assert.ok(!strictV2.permissions.includes('world:read'));
  assert.ok(!strictV2.permissions.includes('cast:read'));
  assert.ok(strictV2.permissions.includes('vars:write:rpg.'));
  assert.ok(strictV2.permissions.includes('storage:read'));
  assert.deepEqual(getExtensionSlots(strictV2), ['composer-bar', 'message-footer']);
});

test('manifestV2: parseExtensionInput & exportExtensionJson preserve v2 metadata', () => {
  const raw = JSON.stringify({
    manifestVersion: 2,
    id: 'rpg-hud',
    name: 'RPG HUD',
    version: '2.1.0',
    slots: ['composer-bar', 'side-panel'],
    permissions: ['vars:read', 'vars:write:rpg.', 'storage:write', 'ui:toast', 'ui:dialog', 'bus:pub', 'bus:sub'],
    html: '<div>HUD</div>',
  });
  const parsed = parseExtensionInput(raw);
  assert.equal((parsed as unknown as { manifestVersion?: number }).manifestVersion, 2);
  assert.deepEqual(getExtensionSlots(parsed), ['composer-bar', 'side-panel']);
  assert.ok(parsed.permissions.includes('vars:write:rpg.' as never));

  const roundTrip = JSON.parse(exportExtensionJson(parsed));
  assert.equal(roundTrip.manifestVersion, 2);
  assert.deepEqual(roundTrip.slots, ['composer-bar', 'side-panel']);

  const htmlV2 = parseExtensionInput(
    '<title>V2 HTML</title><script>Starlore.storage.get("k"); Starlore.ui.toast("hi"); Starlore.bus.sub("ext:a", function(){});</script>',
    'v2.html'
  );
  assert.ok(htmlV2.permissions.includes('storage:read' as never));
  assert.ok(htmlV2.permissions.includes('ui:toast' as never));
  assert.ok(htmlV2.permissions.includes('bus:sub' as never));
});

test('manifestV2: isVarWriteAllowed enforces prefix scope and blocks unsafe keys', () => {
  assert.equal(isValidPermissionV2('vars:write:rpg.'), true);
  assert.equal(isValidPermissionV2('vars:write:'), false);
  assert.equal(isValidPermissionV2('vars:write:../bad'), false);
  assert.equal(isValidPermissionV2('vars:write:__proto__'), false);

  const scoped = ['vars:read', 'vars:write:rpg.', 'vars:write:bag_'];
  assert.equal(isVarWriteAllowed(scoped, 'rpg.hp'), true);
  assert.equal(isVarWriteAllowed(scoped, 'bag_gold'), true);
  assert.equal(isVarWriteAllowed(scoped, 'affection'), false);
  assert.equal(isVarWriteAllowed(scoped, 'rpg'), false);
  assert.equal(isVarWriteAllowed(scoped, '__proto__'), false);
  assert.equal(isVarWriteAllowed(['vars:write'], 'anyKey'), true);
  assert.equal(isVarWriteAllowed(['vars:write'], 'constructor'), false);
  assert.equal(isVarWriteAllowed(['vars:read'], 'hp'), false);

  assert.equal(describePermissionV2('vars:write:rpg.').sensitive, true);
  assert.match(describePermissionV2('vars:write:rpg.').label, /rpg\.\*/);
});

test('manifestV2: diffExtensionPermissions detects escalation and subsumed prefixes', () => {
  // Adding non-sensitive permission is not escalated
  const d1 = diffExtensionPermissions(['vars:read'], ['vars:read', 'world:read', 'ui:toast']);
  assert.equal(d1.escalated, false);
  assert.deepEqual(d1.added, ['world:read', 'ui:toast']);
  assert.deepEqual(d1.addedSensitive, []);

  // Adding sensitive permission triggers escalation
  const d2 = diffExtensionPermissions(['vars:read'], ['vars:read', 'directive:send', 'storage:write', 'ui:dialog']);
  assert.equal(d2.escalated, true);
  assert.deepEqual(d2.addedSensitive, ['directive:send', 'storage:write', 'ui:dialog']);

  // Broadening scoped prefix to full vars:write triggers escalation
  const d3 = diffExtensionPermissions(['vars:write:rpg.'], ['vars:write']);
  assert.equal(d3.escalated, true);
  assert.deepEqual(d3.addedSensitive, ['vars:write']);

  // Narrower prefix already covered by broader prefix or vars:write is NOT escalated
  assert.equal(diffExtensionPermissions(['vars:write'], ['vars:write', 'vars:write:rpg.hp']).escalated, false);
  assert.equal(diffExtensionPermissions(['vars:write:rpg.'], ['vars:write:rpg.', 'vars:write:rpg.hp']).escalated, false);

  // Disjoint prefix IS escalated
  const d4 = diffExtensionPermissions(['vars:write:rpg.'], ['vars:write:rpg.', 'vars:write:story.']);
  assert.equal(d4.escalated, true);
  assert.deepEqual(d4.addedSensitive, ['vars:write:story.']);
});

test('extensionKv: isolates by extId + sessionId and enforces 256 KB per-extension quota', async () => {
  __resetExtKvMemoryForTests();

  await extKvSet({ extId: 'ext-a', sessionId: 's1' }, 'hp', 100);
  await extKvSet({ extId: 'ext-a', sessionId: 's2' }, 'hp', 50);
  await extKvSet({ extId: 'ext-a' }, 'prefs', { theme: 'compact' });
  await extKvSet({ extId: 'ext-b', sessionId: 's1' }, 'hp', 999);

  assert.equal(await extKvGet({ extId: 'ext-a', sessionId: 's1' }, 'hp'), 100);
  assert.equal(await extKvGet({ extId: 'ext-a', sessionId: 's2' }, 'hp'), 50);
  assert.deepEqual(await extKvGet({ extId: 'ext-a' }, 'prefs'), { theme: 'compact' });
  assert.equal(await extKvGet({ extId: 'ext-b', sessionId: 's1' }, 'hp'), 999);
  assert.deepEqual(await extKvListKeys({ extId: 'ext-a', sessionId: 's1' }), ['hp']);

  // Overwrite works cleanly and delete/clear stay isolated
  await extKvSet({ extId: 'ext-a', sessionId: 's1' }, 'hp', 80);
  assert.equal(await extKvGet({ extId: 'ext-a', sessionId: 's1' }, 'hp'), 80);
  await extKvDelete({ extId: 'ext-a', sessionId: 's1' }, 'hp');
  assert.equal(await extKvGet({ extId: 'ext-a', sessionId: 's1' }, 'hp'), undefined);
  await extKvClear('ext-a', 's2');
  assert.equal(await extKvGet({ extId: 'ext-a', sessionId: 's2' }, 'hp'), undefined);
  assert.deepEqual(await extKvGet({ extId: 'ext-a' }, 'prefs'), { theme: 'compact' });
  assert.equal(await extKvGet({ extId: 'ext-b', sessionId: 's1' }, 'hp'), 999);

  // Reject undefined value
  await assert.rejects(() => extKvSet({ extId: 'ext-a' }, 'bad', undefined));

  // Enforce 256 KB per-extension quota across sessions
  const big = 'x'.repeat(EXTENSION_KV_MAX_BYTES - 100);
  await extKvSet({ extId: 'ext-q', sessionId: 's1' }, 'blob', big);
  assert.ok((await extKvUsageBytes('ext-q')) <= EXTENSION_KV_MAX_BYTES);
  await assert.rejects(
    () => extKvSet({ extId: 'ext-q', sessionId: 's2' }, 'overflow', 'y'.repeat(200)),
    (err: unknown) => err instanceof ExtensionKvQuotaError && err.code === 'QUOTA_EXCEEDED'
  );
  // Replacing the big key with same size still succeeds (previous bytes excluded)
  await extKvSet({ extId: 'ext-q', sessionId: 's1' }, 'blob', big);
  // Another extension still has its full quota
  await extKvSet({ extId: 'ext-other' }, 'ok', 1);
  assert.equal(await extKvGet({ extId: 'ext-other' }, 'ok'), 1);
});

test('sandboxBridge: directive:send rate limiter enforces 1 call / 3s', () => {
  assert.equal(DIRECTIVE_MIN_INTERVAL_MS, 3000);
  const limiter = createDirectiveRateLimiter();
  assert.deepEqual(limiter.tryAcquire(1000), { allowed: true });
  const denied = limiter.tryAcquire(2500);
  assert.equal(denied.allowed, false);
  if (!denied.allowed) assert.equal(denied.retryAfterMs, 1500);
  assert.deepEqual(limiter.tryAcquire(3999).allowed, false);
  assert.deepEqual(limiter.tryAcquire(4000), { allowed: true });
  limiter.reset();
  assert.deepEqual(limiter.tryAcquire(4001), { allowed: true });
});

test('sandboxBridge: v2 RPC envelope, scoped vars:write, bus isolation & v1 compat', () => {
  const perms = buildBridgePerms(
    ['vars:read', 'vars:write:rpg.', 'storage:read', 'storage:write', 'ui:toast', 'ui:dialog', 'bus:pub', 'bus:sub'],
    2
  );

  // Scoped var write enforced on both v2 and v1 messages
  assert.deepEqual(
    interpretFrameMessage(
      { proto: BRIDGE_PROTO_V2, id: 'f1', reqId: 'r1', type: 'vars.set', payload: { key: 'rpg.hp', value: 42 } },
      'f1',
      perms
    ),
    { kind: 'vars-write', patch: { 'rpg.hp': 42 }, reqId: 'r1' }
  );
  assert.equal(
    interpretFrameMessage(
      { proto: BRIDGE_PROTO_V2, id: 'f1', type: 'vars.set', payload: { key: 'affection', value: 99 } },
      'f1',
      perms
    ),
    null
  );
  assert.deepEqual(
    interpretFrameMessage(
      { proto: BRIDGE_PROTO_V2, id: 'f1', type: 'vars.patch', payload: { patch: { 'rpg.mp': 10, secret: 1 } } },
      'f1',
      perms
    ),
    { kind: 'vars-write', patch: { 'rpg.mp': 10 }, reqId: undefined }
  );
  // v1 flat message still enforces prefix scope
  assert.equal(
    interpretFrameMessage({ id: 'f1', type: 'starlore-var-set', key: 'gold', value: 1 }, 'f1', perms),
    null
  );
  assert.deepEqual(
    interpretFrameMessage({ id: 'f1', type: 'starlore-var-set', key: 'rpg.gold', value: 5 }, 'f1', perms),
    { kind: 'vars-write', patch: { 'rpg.gold': 5 } }
  );

  // v2 granular world:read / cast:read denied when only session:read in v2
  const sessionOnlyV2 = buildBridgePerms(['session:read'], 2);
  assert.equal(interpretFrameMessage({ proto: BRIDGE_PROTO_V2, id: 'f1', type: 'world.get' }, 'f1', sessionOnlyV2), null);
  assert.equal(interpretFrameMessage({ proto: BRIDGE_PROTO_V2, id: 'f1', type: 'cast.get' }, 'f1', sessionOnlyV2), null);
  // v1 session:read still grants world/cast
  const sessionOnlyV1 = buildBridgePerms(['session:read'], 1);
  assert.deepEqual(interpretFrameMessage({ id: 'f1', type: 'starlore-world-request' }, 'f1', sessionOnlyV1), { kind: 'request', what: 'world' });

  // storage / ui / bus RPC envelopes
  assert.deepEqual(
    interpretFrameMessage({ proto: BRIDGE_PROTO_V2, id: 'f1', reqId: 'r2', type: 'storage.get', payload: { key: 'k' } }, 'f1', perms),
    { kind: 'storage-get', key: 'k', reqId: 'r2' }
  );
  assert.deepEqual(
    interpretFrameMessage({ proto: BRIDGE_PROTO_V2, id: 'f1', reqId: 'r3', type: 'storage.set', payload: { key: 'k', value: { a: 1 } } }, 'f1', perms),
    { kind: 'storage-set', key: 'k', value: { a: 1 }, reqId: 'r3' }
  );
  assert.deepEqual(
    interpretFrameMessage({ proto: BRIDGE_PROTO_V2, id: 'f1', reqId: 'r4', type: 'storage.delete', payload: { key: 'k' } }, 'f1', perms),
    { kind: 'storage-delete', key: 'k', reqId: 'r4' }
  );
  assert.deepEqual(
    interpretFrameMessage({ proto: BRIDGE_PROTO_V2, id: 'f1', reqId: 'r5', type: 'ui.toast', payload: { message: '完成', tone: 'success' } }, 'f1', perms),
    { kind: 'ui-toast', toast: { message: '完成', tone: 'success' }, reqId: 'r5' }
  );
  assert.deepEqual(
    interpretFrameMessage(
      { proto: BRIDGE_PROTO_V2, id: 'f1', reqId: 'r6', type: 'ui.dialog', payload: { mode: 'prompt', title: '输入', message: '名称？', defaultValue: '剑' } },
      'f1',
      perms
    ),
    { kind: 'ui-dialog', dialog: { mode: 'prompt', title: '输入', message: '名称？', defaultValue: '剑', placeholder: undefined }, reqId: 'r6' }
  );

  // bus:pub restricted to ext:* namespace
  assert.equal(
    interpretFrameMessage({ proto: BRIDGE_PROTO_V2, id: 'f1', type: 'bus.pub', payload: { event: 'turn:end', payload: {} } }, 'f1', perms),
    null
  );
  assert.deepEqual(
    interpretFrameMessage({ proto: BRIDGE_PROTO_V2, id: 'f1', type: 'bus.pub', payload: { event: 'ext:dice', payload: { roll: 20 } } }, 'f1', perms),
    { kind: 'bus-pub', event: 'ext:dice', payload: { roll: 20 }, reqId: undefined }
  );

  assert.deepEqual(buildBridgeReplyV2('f1', 'r2', { ok: true, data: 123 }), {
    proto: BRIDGE_PROTO_V2,
    id: 'f1',
    reqId: 'r2',
    type: 'rpc.reply',
    payload: { ok: true, data: 123 },
  });

  // Extension bus pub/sub + unsubscribe + host eventBus bridge
  __clearExtensionBusForTests();
  const seen: unknown[] = [];
  const offExt = subscribeExtensionBusEvent('ext:ping', (p) => seen.push(p));
  assert.equal(publishExtensionBusEvent('ext:ping', { n: 1 }), true);
  assert.equal(publishExtensionBusEvent('turn:end', {}), false);
  offExt();
  publishExtensionBusEvent('ext:ping', { n: 2 });
  assert.deepEqual(seen, [{ n: 1 }]);

  const hostSeen: unknown[] = [];
  const offHost = subscribeExtensionBusEvent('world:updated', (p) => hostSeen.push(p));
  eventBus.emit('world:updated', { sessionId: 's1' });
  offHost();
  eventBus.emit('world:updated', { sessionId: 's2' });
  assert.deepEqual(hostSeen, [{ sessionId: 's1' }]);

  // Generated bridge script parses cleanly and covers all BRIDGE_API_SPEC methods + unsubscribe
  const script = buildBridgeScript('f1', perms, 'dark');
  assert.doesNotThrow(() => new Function(stripScriptTags(script)));
  for (const entry of BRIDGE_API_SPEC) {
    assert.ok(script.includes(`${entry.name}: function`), `missing ${entry.name}`);
  }
  assert.match(script, /onVarsChange: function\(fn\) \{ return subList/);
  assert.match(script, /onThemeChange: function\(fn\) \{ return subList/);
  assert.match(script, /onRoomChange: function\(fn\) \{[^\n]*return subList/);
  assert.match(script, /onTurnEnd: function\(fn\) \{[^\n]*return subList/);
});
