import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldAutoOpenSetupWizard } from '../src/components/settings/setupWizardState.ts';

test('setupWizardState: 未填 Key 且指向云端接口时默认展开', () => {
  assert.equal(
    shouldAutoOpenSetupWizard({ apiKey: '', baseUrl: 'https://api.deepseek.com/v1' }),
    true
  );
  assert.equal(
    shouldAutoOpenSetupWizard({ apiKey: '   ', baseUrl: 'https://api.openai.com/v1' }),
    true
  );
});

test('setupWizardState: 本机地址即使没填 Key 也不默认展开', () => {
  assert.equal(
    shouldAutoOpenSetupWizard({ apiKey: '', baseUrl: 'http://127.0.0.1:1234/v1' }),
    false
  );
  assert.equal(
    shouldAutoOpenSetupWizard({ apiKey: '', baseUrl: 'http://localhost:11434/v1' }),
    false
  );
});

test('setupWizardState: 已填 Key 时不默认展开', () => {
  assert.equal(
    shouldAutoOpenSetupWizard({ apiKey: 'sk-test', baseUrl: 'https://api.deepseek.com/v1' }),
    false
  );
});
