import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { prefersReducedMotion } from '../src/utils/motionPrefs.ts';

describe('motionPrefs', () => {
  it('无 window 环境安全返回 false', () => {
    assert.equal(prefersReducedMotion(), false);
  });

  it('读取 matchMedia(prefers-reduced-motion: reduce)', () => {
    const prev = (globalThis as { window?: unknown }).window;
    let flag = true;
    (globalThis as { window?: unknown }).window = {
      matchMedia: (q: string) => ({
        matches: q === '(prefers-reduced-motion: reduce)' && flag,
      }),
    };
    try {
      assert.equal(prefersReducedMotion(), true);
      flag = false;
      assert.equal(prefersReducedMotion(), false);
    } finally {
      (globalThis as { window?: unknown }).window = prev;
    }
  });
});
