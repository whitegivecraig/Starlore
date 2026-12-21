import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldOfferConnectionCheck } from '../src/utils/connectionError.ts';
import { normalizeSettingsAnchor, settingsAnchorSelector } from '../src/utils/settingsAnchor.ts';

test('连接类报错标题提供「检查接口连接」', () => {
  assert.equal(shouldOfferConnectionCheck('连不上本地服务'), true);
  assert.equal(shouldOfferConnectionCheck('连不上接口（可能被跨域拦截）'), true);
  assert.equal(shouldOfferConnectionCheck('鉴权失败（401）'), true);
  assert.equal(shouldOfferConnectionCheck('鉴权失败（403）'), true);
  assert.equal(shouldOfferConnectionCheck('找不到接口或模型（404）'), true);
  assert.equal(shouldOfferConnectionCheck('还没选模型'), true);
  assert.equal(shouldOfferConnectionCheck('等首字太久，已停下'), true);
});

test('非连接类报错不提供该入口', () => {
  assert.equal(shouldOfferConnectionCheck('触发限流（429）'), false);
  assert.equal(shouldOfferConnectionCheck('请求被拒绝（400）'), false);
  assert.equal(shouldOfferConnectionCheck('服务端错误（502）'), false);
  assert.equal(shouldOfferConnectionCheck('生成中途卡住，已停下'), false);
  assert.equal(shouldOfferConnectionCheck('生成失败'), false);
  assert.equal(shouldOfferConnectionCheck(''), false);
  assert.equal(shouldOfferConnectionCheck(null), false);
  assert.equal(shouldOfferConnectionCheck(undefined), false);
});

test('normalizeSettingsAnchor：合法锚点小写去空格，非法字符拒绝', () => {
  assert.equal(normalizeSettingsAnchor('api-connection'), 'api-connection');
  assert.equal(normalizeSettingsAnchor('  Reading-Prefs  '), 'reading-prefs');
  assert.equal(normalizeSettingsAnchor('a1'), 'a1');
  assert.equal(normalizeSettingsAnchor(''), null);
  assert.equal(normalizeSettingsAnchor('bad anchor'), null);
  assert.equal(normalizeSettingsAnchor('x"]'), null);
  assert.equal(normalizeSettingsAnchor('[data-setting-anchor]'), null);
  assert.equal(normalizeSettingsAnchor('-leading'), null);
  assert.equal(normalizeSettingsAnchor('a'.repeat(65)), null);
  assert.equal(normalizeSettingsAnchor(null), null);
  assert.equal(normalizeSettingsAnchor(123), null);
});

test('settingsAnchorSelector：生成属性选择器，非法返回 null', () => {
  assert.equal(
    settingsAnchorSelector('api-generation'),
    '[data-setting-anchor="api-generation"]'
  );
  assert.equal(settingsAnchorSelector('API-CONNECTION'), '[data-setting-anchor="api-connection"]');
  assert.equal(settingsAnchorSelector('bad"quote'), null);
  assert.equal(settingsAnchorSelector(undefined), null);
});