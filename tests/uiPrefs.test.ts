import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  readUiPref,
  readUiPrefBool,
  readUiPrefJson,
  readUiPrefNumber,
  removeUiPref,
  writeUiPref,
  type StorageLike,
} from '../src/utils/uiPrefs.ts';

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

describe('uiPrefs', () => {
  it('字符串读写与删除正常', () => {
    const store = makeMemoryStorage();
    assert.equal(readUiPref('k', 'def', store), 'def');
    assert.equal(writeUiPref('k', 'val', store), true);
    assert.equal(readUiPref('k', 'def', store), 'val');
    removeUiPref('k', store);
    assert.equal(readUiPref('k', 'def', store), 'def');
  });

  it('布尔解析兼容 true/false/1/0 与缺失回退', () => {
    const store = makeMemoryStorage();
    assert.equal(readUiPrefBool('b', true, store), true);
    writeUiPref('b', 'true', store);
    assert.equal(readUiPrefBool('b', false, store), true);
    writeUiPref('b', '0', store);
    assert.equal(readUiPrefBool('b', true, store), false);
    writeUiPref('b', 'invalid', store);
    assert.equal(readUiPrefBool('b', true, store), true);
  });

  it('数值读取自动夹取区间并过滤脏值', () => {
    const store = makeMemoryStorage();
    assert.equal(readUiPrefNumber('n', { fallback: 400, min: 300, max: 720 }, store), 400);
    writeUiPref('n', '100', store);
    assert.equal(readUiPrefNumber('n', { fallback: 400, min: 300, max: 720 }, store), 300);
    writeUiPref('n', '999', store);
    assert.equal(readUiPrefNumber('n', { fallback: 400, min: 300, max: 720 }, store), 720);
    writeUiPref('n', 'abc', store);
    assert.equal(readUiPrefNumber('n', { fallback: 400, min: 300, max: 720 }, store), 400);
  });

  it('JSON 解析失败回退默认值且异常 storage 静默降级', () => {
    const store = makeMemoryStorage();
    writeUiPref('j', '{bad json', store);
    assert.deepEqual(readUiPrefJson('j', [1, 2], store), [1, 2]);
    writeUiPref('j', JSON.stringify(['a', 'b']), store);
    assert.deepEqual(readUiPrefJson('j', [], store), ['a', 'b']);

    const broken: StorageLike = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('denied'); },
    };
    assert.equal(readUiPref('x', 'safe', broken), 'safe');
    assert.equal(writeUiPref('x', 'v', broken), false);
    removeUiPref('x', broken);
  });
});
