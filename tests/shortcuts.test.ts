import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SHORTCUT_DEFS,
  formatShortcutKeys,
  matchShortcut,
} from '../src/utils/shortcuts.ts';

describe('shortcuts', () => {
  it('Windows 下 Ctrl+K 打开管家', () => {
    assert.equal(
      matchShortcut({ key: 'k', ctrlKey: true }, { platform: 'other', editable: false, modalOpen: false }),
      'open-workbench'
    );
  });

  it('Mac 下 Cmd+K 打开管家，Ctrl+K 不触发', () => {
    assert.equal(
      matchShortcut({ key: 'k', metaKey: true }, { platform: 'mac', editable: false, modalOpen: false }),
      'open-workbench'
    );
    assert.equal(
      matchShortcut({ key: 'k', ctrlKey: true }, { platform: 'mac', editable: false, modalOpen: false }),
      null
    );
  });

  it('Ctrl/Cmd+F 打开当前存档查找', () => {
    assert.equal(
      matchShortcut({ key: 'F', ctrlKey: true }, { platform: 'other', editable: false, modalOpen: false }),
      'find-in-chat'
    );
    assert.equal(
      matchShortcut({ key: 'f', metaKey: true }, { platform: 'mac', editable: false, modalOpen: false }),
      'find-in-chat'
    );
  });

  it('? 与 Shift+/ 打开快捷键速查', () => {
    assert.equal(
      matchShortcut({ key: '?' }, { platform: 'other', editable: false, modalOpen: false }),
      'show-shortcuts'
    );
    assert.equal(
      matchShortcut({ key: '/', shiftKey: true }, { platform: 'other', editable: false, modalOpen: false }),
      'show-shortcuts'
    );
  });

  it('编辑态只放行 Escape', () => {
    assert.equal(
      matchShortcut({ key: 'Escape' }, { platform: 'other', editable: true, modalOpen: false }),
      'escape'
    );
    assert.equal(
      matchShortcut({ key: 'k', ctrlKey: true }, { platform: 'other', editable: true, modalOpen: false }),
      null
    );
    assert.equal(
      matchShortcut({ key: '?' }, { platform: 'other', editable: true, modalOpen: false }),
      null
    );
  });

  it('输入法组合态一律忽略', () => {
    assert.equal(
      matchShortcut(
        { key: 'Escape', isComposing: true },
        { platform: 'other', editable: false, modalOpen: false }
      ),
      null
    );
    assert.equal(
      matchShortcut(
        { key: 'k', ctrlKey: true },
        { platform: 'other', editable: false, modalOpen: false, composing: true }
      ),
      null
    );
  });

  it('弹窗打开时只放行 Esc 与 ?', () => {
    assert.equal(
      matchShortcut({ key: 'Escape' }, { platform: 'other', editable: false, modalOpen: true }),
      'escape'
    );
    assert.equal(
      matchShortcut({ key: '?' }, { platform: 'other', editable: false, modalOpen: true }),
      'show-shortcuts'
    );
    assert.equal(
      matchShortcut({ key: 'f', ctrlKey: true }, { platform: 'other', editable: false, modalOpen: true }),
      null
    );
  });

  it('Alt + +/- 匹配字号调节', () => {
    assert.equal(
      matchShortcut({ key: '+', altKey: true }, { platform: 'other', editable: false, modalOpen: false }),
      'font-increase'
    );
    assert.equal(
      matchShortcut({ key: '=', altKey: true }, { platform: 'other', editable: false, modalOpen: false }),
      'font-increase'
    );
    assert.equal(
      matchShortcut({ key: '-', altKey: true }, { platform: 'other', editable: false, modalOpen: false }),
      'font-decrease'
    );
  });

  it('平台键帽格式化正确', () => {
    const wb = SHORTCUT_DEFS.find((d) => d.id === 'open-workbench')!;
    assert.deepEqual(formatShortcutKeys(wb, 'mac'), ['⌘', 'K']);
    assert.deepEqual(formatShortcutKeys(wb, 'other'), ['Ctrl', 'K']);
  });
});
