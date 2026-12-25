import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { splitActionBar } from '../src/utils/messageActionLayout.ts';

describe('splitActionBar', () => {
  it('桌面默认主区最多 5 个，其余进 overflow', () => {
    const res = splitActionBar([
      'swipe',
      'regenerate',
      'continue',
      'replySuggest',
      'speak',
      'image',
      'copy',
    ]);
    assert.deepEqual(res.primary, ['swipe', 'regenerate', 'continue', 'replySuggest', 'speak']);
    assert.deepEqual(res.overflow, ['image', 'copy']);
  });

  it('compact 模式主区最多 3 个', () => {
    const res = splitActionBar(['regenerate', 'continue', 'speak', 'copy', 'edit'], {
      compact: true,
    });
    assert.deepEqual(res.primary, ['regenerate', 'continue', 'speak']);
    assert.deepEqual(res.overflow, ['copy', 'edit']);
  });

  it('delete 永远不进主区（即使排在第一位）', () => {
    const res = splitActionBar(['delete', 'copy', 'edit'], { maxPrimary: 5 });
    assert.deepEqual(res.primary, ['copy', 'edit']);
    assert.deepEqual(res.overflow, ['delete']);
  });

  it('保留用户自定义顺序', () => {
    const res = splitActionBar(['copy', 'branch', 'edit', 'speak'], { maxPrimary: 2 });
    assert.deepEqual(res.primary, ['copy', 'branch']);
    assert.deepEqual(res.overflow, ['edit', 'speak']);
  });

  it('空列表返回空 primary 和 overflow', () => {
    assert.deepEqual(splitActionBar([]), { primary: [], overflow: [] });
  });

  it('maxPrimary=0 时全部进 overflow', () => {
    const res = splitActionBar(['copy', 'edit'], { maxPrimary: 0 });
    assert.deepEqual(res.primary, []);
    assert.deepEqual(res.overflow, ['copy', 'edit']);
  });

  it('自定义 maxPrimary 优先于 compact', () => {
    const res = splitActionBar(['copy', 'edit', 'branch', 'speak'], {
      compact: true,
      maxPrimary: 4,
    });
    assert.deepEqual(res.primary, ['copy', 'edit', 'branch', 'speak']);
    assert.deepEqual(res.overflow, []);
  });

  it('负数 maxPrimary 按 0 处理', () => {
    const res = splitActionBar(['copy'], { maxPrimary: -2 });
    assert.deepEqual(res.primary, []);
    assert.deepEqual(res.overflow, ['copy']);
  });
});
