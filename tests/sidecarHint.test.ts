import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SIDECAR_HINT_MIN_TURNS,
  getSidecarHintReason,
} from '../src/utils/sidecarHint.ts';

const base = {
  demoMode: false,
  sidecarEnabled: false,
  autoSummary: true,
  messageCount: SIDECAR_HINT_MIN_TURNS * 2,
  dismissed: false,
};

test('sidecarHint: distinguishes auto-summary vs long-chat at 30+ turns', () => {
  assert.equal(getSidecarHintReason(base), 'auto-summary');
  assert.equal(getSidecarHintReason({ ...base, autoSummary: false }), 'long-chat');
  assert.equal(getSidecarHintReason({ ...base, autoSummary: undefined }), 'long-chat');
  assert.equal(getSidecarHintReason({ ...base, messageCount: 80 }), 'auto-summary');
});

test('sidecarHint: stays hidden below 30 turns', () => {
  assert.equal(getSidecarHintReason({ ...base, messageCount: 58 }), null);
  assert.equal(getSidecarHintReason({ ...base, messageCount: 59 }), null);
});

test('sidecarHint: stays hidden in demo mode, when sidecar is enabled, or after dismiss', () => {
  assert.equal(getSidecarHintReason({ ...base, demoMode: true }), null);
  assert.equal(getSidecarHintReason({ ...base, sidecarEnabled: true }), null);
  assert.equal(getSidecarHintReason({ ...base, dismissed: true }), null);
});
