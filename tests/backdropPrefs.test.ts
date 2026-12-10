import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampBackdropConfig,
  resolveBackdropUrl,
} from '../src/utils/backdropPrefs.ts';

test('backdropPrefs: resolves landscape (4:3 PC) and portrait (9:20 mobile) assets properly', () => {
  const cfg = {
    landscapeUrl: 'data:image/jpeg;base64,pc43',
    portraitUrl: 'data:image/jpeg;base64,mobile920',
    fallbackUrl: 'data:image/jpeg;base64,common',
    overlayOpacity: 80,
    blurPx: 4,
  };

  // 4:3 PC (1024x768)
  assert.equal(resolveBackdropUrl(cfg, 1024, 768), cfg.landscapeUrl);
  // 9:20 Mobile (360x800, 412x915)
  assert.equal(resolveBackdropUrl(cfg, 360, 800), cfg.portraitUrl);
  assert.equal(resolveBackdropUrl(cfg, 412, 915), cfg.portraitUrl);

  // Fallback when dedicated slot missing
  assert.equal(
    resolveBackdropUrl({ ...cfg, portraitUrl: undefined }, 360, 800),
    cfg.fallbackUrl
  );
  assert.equal(
    resolveBackdropUrl({ ...cfg, landscapeUrl: undefined, fallbackUrl: undefined }, 1024, 768),
    cfg.portraitUrl
  );
});

test('backdropPrefs: clamps overlayOpacity and blurPx within safe readable bounds', () => {
  const low = clampBackdropConfig({ overlayOpacity: 5, blurPx: -3 });
  assert.equal(low.overlayOpacity, 35);
  assert.equal(low.blurPx, 0);

  const high = clampBackdropConfig({ overlayOpacity: 120, blurPx: 40 });
  assert.equal(high.overlayOpacity, 94);
  assert.equal(high.blurPx, 16);
});
