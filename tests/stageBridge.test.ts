import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStageHtml, mapEmotionToStageParams } from '../src/utils/stageBridge.ts';

test('stageBridge: mapEmotionToStageParams maps all 6 emotions cleanly', () => {
  assert.equal(mapEmotionToStageParams('neutral').expression, 'neutral');
  assert.equal(mapEmotionToStageParams('happy').expression, 'happy');
  assert.equal(mapEmotionToStageParams('sad').expression, 'sad');
  assert.equal(mapEmotionToStageParams('angry').expression, 'angry');
  assert.equal(mapEmotionToStageParams('shy').expression, 'relaxed');
  assert.equal(mapEmotionToStageParams('surprised').expression, 'surprised');
});

test('stageBridge: buildStageHtml generates isolated VRM and Live2D stage documents', () => {
  const vrmHtml = buildStageHtml({
    type: 'vrm',
    modelUrl: 'https://example.com/model.vrm',
    characterName: '林晚<test>',
  });
  assert.ok(vrmHtml.includes('VRMLoaderPlugin'));
  assert.ok(vrmHtml.includes('starlore-stage-state'));
  assert.ok(vrmHtml.includes('https://example.com/model.vrm'));
  assert.ok(vrmHtml.includes('林晚&lt;test>'));

  const live2dHtml = buildStageHtml({
    type: 'live2d',
    modelUrl: 'https://example.com/char.model3.json',
    characterName: '阿澈',
  });
  assert.ok(live2dHtml.includes('starlore-stage-state'));
  assert.ok(live2dHtml.includes('https://example.com/char.model3.json'));
  assert.ok(live2dHtml.includes('pixi-live2d-display@0.4.0/dist/cubism4.min.js'));
  assert.ok(live2dHtml.includes('live2dcubismcore.min.js'));
  assert.ok(live2dHtml.includes('Live2DModel.from'));

  const rigHtml = buildStageHtml({
    type: 'rig',
    modelUrl: 'http://asset.localhost/C:/models/rig.json',
    characterName: '测试角色',
  });
  assert.ok(rigHtml.includes('starlore-stage-state'));
  assert.ok(rigHtml.includes('custom-2d-mesh-rig-v1'));
  assert.ok(rigHtml.includes('PIXI.SimpleMesh'));
  assert.ok(rigHtml.includes('headPivot'));
  assert.ok(rigHtml.includes('mouthOpen'));
});
