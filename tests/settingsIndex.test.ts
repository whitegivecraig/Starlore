import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SETTINGS_SEARCH_INDEX, searchSettings } from '../src/utils/settingsIndex.ts';

function collectSourceAnchors(dir: string): Set<string> {
  const anchors = new Set<string>();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const a of collectSourceAnchors(full)) anchors.add(a);
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      const content = fs.readFileSync(full, 'utf8');
      for (const match of content.matchAll(/(?:data-setting-anchor|anchor)="([^"]+)"/g)) {
        anchors.add(match[1]);
      }
    }
  }
  return anchors;
}

describe('settingsIndex', () => {
  it('索引条目 ID 唯一且关键词覆盖 11 个子面板', () => {
    const ids = new Set<string>();
    const tabs = new Set<string>();
    for (const item of SETTINGS_SEARCH_INDEX) {
      assert.equal(ids.has(item.id), false, `重复 id: ${item.id}`);
      ids.add(item.id);
      tabs.add(item.tab);
    }
    assert.ok(SETTINGS_SEARCH_INDEX.length >= 45, `索引条目过少: ${SETTINGS_SEARCH_INDEX.length}`);
    assert.equal(tabs.size, 11, `应覆盖 11 个子面板，实际 ${tabs.size}`);
  });

  it('每个声明的 anchor 在源码 data-setting-anchor 中真实存在', () => {
    const anchors = collectSourceAnchors(path.resolve('src'));
    for (const item of SETTINGS_SEARCH_INDEX) {
      if (item.anchor) {
        assert.ok(
          anchors.has(item.anchor),
          `设置索引 ${item.id} 的 anchor "${item.anchor}" 在 src/ 中不存在`
        );
      }
    }
  });

  it('高频关键词均能准确命中', () => {
    for (const kw of ['旁路', '超时', '音色', '壁纸', '回车', '账本']) {
      assert.ok(searchSettings(kw).length > 0, `关键词「${kw}」未命中任何设置项`);
    }
    assert.deepEqual(searchSettings('   '), []);
  });
});
