import type { EmotionTag } from './emotionSprite.ts';

export interface StageEmotionMeta {
  emotion: EmotionTag;
  expression: 'neutral' | 'happy' | 'sad' | 'angry' | 'relaxed' | 'surprised';
  label: string;
}

const EMOTION_META: Record<EmotionTag, StageEmotionMeta> = {
  neutral: { emotion: 'neutral', expression: 'neutral', label: '平静' },
  happy: { emotion: 'happy', expression: 'happy', label: '愉悦' },
  sad: { emotion: 'sad', expression: 'sad', label: '低落' },
  angry: { emotion: 'angry', expression: 'angry', label: '愠怒' },
  shy: { emotion: 'shy', expression: 'relaxed', label: '羞怯' },
  surprised: { emotion: 'surprised', expression: 'surprised', label: '惊讶' },
};

export function mapEmotionToStageParams(emotion: EmotionTag): StageEmotionMeta {
  return EMOTION_META[emotion] ?? EMOTION_META.neutral;
}

/**
 * 生成按需隔离的 VRM 3D / Live2D 舞台 HTML（在沙盒 iframe 内按需加载渲染器，主包 0 体积开销）。
 * 通过 postMessage 接收 `{ type: 'starlore-stage-state', emotion, expression, speaking, speechLevel }`。
 */
export function buildStageHtml(params: {
  type: 'vrm' | 'live2d' | 'rig';
  modelUrl: string;
  characterName: string;
}): string {
  const safeUrl = JSON.stringify(params.modelUrl.trim());
  const safeName = JSON.stringify(params.characterName);

  if (params.type === 'vrm') {
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: transparent; color: #e2e8f0; font-family: system-ui, sans-serif; }
  #status { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 12px; text-align: center; padding: 12px; opacity: 0.8; pointer-events: none; }
  canvas { display: block; width: 100%; height: 100%; }
</style>
<script type="importmap">
{
  "imports": {
    "three": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js",
    "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/",
    "@pixiv/three-vrm": "https://cdn.jsdelivr.net/npm/@pixiv/three-vrm@3.3.3/lib/three-vrm.module.min.js"
  }
}
</script>
</head>
<body>
<div id="status">正在按需加载 VRM 3D 舞台（${params.characterName.replace(/</g, '&lt;')}）…</div>
<script type="module">
  const statusEl = document.getElementById('status');
  const modelUrl = ${safeUrl};
  const state = { expression: 'neutral', speaking: false, speechLevel: 0 };

  window.addEventListener('message', (ev) => {
    if (ev.data && ev.data.type === 'starlore-stage-state') {
      state.expression = ev.data.expression || 'neutral';
      state.speaking = Boolean(ev.data.speaking);
      state.speechLevel = Number(ev.data.speechLevel || 0);
    }
  });

  try {
    const THREE = await import('three');
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const { VRMLoaderPlugin, VRMUtils } = await import('@pixiv/three-vrm');

    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    document.body.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(28, window.innerWidth / window.innerHeight, 0.1, 20);
    camera.position.set(0, 1.38, 1.55);

    const light = new THREE.DirectionalLight(0xffffff, 1.6);
    light.position.set(1, 2, 1.5);
    scene.add(light);
    scene.add(new THREE.AmbientLight(0xffffff, 0.75));

    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

    let currentVrm = null;
    loader.load(
      modelUrl,
      (gltf) => {
        VRMUtils.removeUnnecessaryVertices(gltf.scene);
        const vrm = gltf.userData.vrm;
        currentVrm = vrm;
        vrm.scene.rotation.y = Math.PI;
        scene.add(vrm.scene);
        statusEl.style.display = 'none';
      },
      undefined,
      () => {
        statusEl.textContent = 'VRM 模型加载失败，请检查 URL 或 CORS 权限。';
      }
    );

    window.addEventListener('resize', () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    });

    const clock = new THREE.Clock();
    function animate() {
      requestAnimationFrame(animate);
      const dt = clock.getDelta();
      const t = clock.elapsedTime;
      if (currentVrm && currentVrm.expressionManager) {
        const em = currentVrm.expressionManager;
        ['happy', 'sad', 'angry', 'relaxed', 'surprised'].forEach((name) => {
          em.setValue(name, state.expression === name ? 0.75 : 0);
        });
        const mouth = state.speaking
          ? Math.min(0.95, 0.25 + Math.abs(Math.sin(t * 14)) * (0.45 + state.speechLevel * 0.4))
          : 0;
        em.setValue('aa', mouth);
        currentVrm.update(dt);
      }
      renderer.render(scene, camera);
    }
    animate();
  } catch (err) {
    statusEl.textContent = '3D 引擎按需加载失败（需联网拉取 Three.js 模块或检查网络）。';
  }
</script>
</body>
</html>`;
  }

  if (params.type === 'rig') {
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: transparent; color: #e2e8f0; font-family: system-ui, sans-serif; }
  #status { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 12px; text-align: center; padding: 12px; opacity: 0.8; pointer-events: none; line-height: 1.6; }
  canvas { display: block; width: 100%; height: 100%; }
</style>
<script src="https://cdn.jsdelivr.net/npm/pixi.js@6.5.10/dist/browser/pixi.min.js"></script>
</head>
<body>
<div id="status">正在按需加载 2D 网格绑定舞台（${params.characterName.replace(/</g, '&lt;')}）…</div>
<script type="module">
  const statusEl = document.getElementById('status');
  const modelUrl = ${safeUrl};
  const state = { expression: 'neutral', speaking: false, speechLevel: 0 };

  window.addEventListener('message', (ev) => {
    if (ev.data && ev.data.type === 'starlore-stage-state') {
      state.expression = ev.data.expression || 'neutral';
      state.speaking = Boolean(ev.data.speaking);
      state.speechLevel = Number(ev.data.speechLevel || 0);
    }
  });

  const BASE_PARAMS = {
    headYaw: 0, headPitch: 0, headRoll: 0,
    eyeOpenL: 1, eyeOpenR: 1, eyeLookX: 0, eyeLookY: 0,
    mouthOpen: 0, mouthSmile: 0,
  };
  // 情绪 -> RIG 参数目标（ARKit 风格命名），每帧平滑逼近。
  const EXPRESSION_TARGETS = {
    neutral:   { headYaw: 0,    headPitch: -0.10, headRoll: 0,    eyeOpenL: 1,    eyeOpenR: 1,    mouthOpen: 0,    mouthSmile: 0 },
    happy:     { headYaw: 0.12, headPitch: -0.18, headRoll: 0.05, eyeOpenL: 0.85, eyeOpenR: 0.85, mouthOpen: 0.15, mouthSmile: 0.75 },
    sad:       { headYaw: -0.08, headPitch: 0.14, headRoll: -0.03, eyeOpenL: 0.7, eyeOpenR: 0.7,  mouthOpen: 0,   mouthSmile: -0.55 },
    angry:     { headYaw: 0.18, headPitch: 0.10, headRoll: 0.08, eyeOpenL: 0.8,  eyeOpenR: 0.8,  mouthOpen: 0.05, mouthSmile: -0.35 },
    relaxed:   { headYaw: -0.06, headPitch: -0.06, headRoll: -0.02, eyeOpenL: 0.85, eyeOpenR: 0.85, mouthOpen: 0, mouthSmile: 0.18 },
    surprised: { headYaw: 0,    headPitch: -0.22, headRoll: 0,    eyeOpenL: 1.05, eyeOpenR: 1.05, mouthOpen: 0.6, mouthSmile: 0.1 },
  };

  let params = Object.assign({}, BASE_PARAMS);

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function resolvePartPath(base, rel) {
    try { return new URL(rel, base).href; } catch (err) {
      const i = base.lastIndexOf('/');
      return (i >= 0 ? base.slice(0, i + 1) : base + '/') + rel;
    }
  }

  // 2D 仿射矩阵 [a,b,c,d,e,f]：x' = a*x + c*y + e；y' = b*x + d*y + f。
  function matIdentity() { return [1, 0, 0, 1, 0, 0]; }
  function matApply(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }
  function matMul(a, b) { // 先应用 b，再应用 a
    return [
      a[0] * b[0] + a[2] * b[1],
      a[1] * b[0] + a[3] * b[1],
      a[0] * b[2] + a[2] * b[3],
      a[1] * b[2] + a[3] * b[3],
      a[0] * b[4] + a[2] * b[5] + a[4],
      a[1] * b[4] + a[3] * b[5] + a[5],
    ];
  }
  function matTranslate(x, y) { return [1, 0, 0, 1, x, y]; }
  function matRotate(angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    return [c, s, -s, c, 0, 0];
  }

  try {
    if (!window.PIXI) throw new Error('PixiJS 未加载（需联网或检查网络）。');

    const app = new PIXI.Application({
      backgroundColor: 0x000000,
      backgroundAlpha: 0,
      antialias: true,
      width: window.innerWidth,
      height: window.innerHeight,
      autoStart: true,
    });
    document.body.appendChild(app.view);

    const root = new PIXI.Container();
    root.sortableChildren = true;
    app.stage.addChild(root);

    const layout = () => {
      const rigW = app.stage.rigCanvasWidth || 876;
      const rigH = app.stage.rigCanvasHeight || 1168;
      const scale = Math.min(window.innerWidth / rigW, window.innerHeight / rigH) * 0.92;
      root.scale.set(scale);
      root.pivot.set(rigW / 2, rigH);
      root.position.set(window.innerWidth / 2, window.innerHeight * 0.985);
    };

    const buildStage = async () => {
      const res = await fetch(modelUrl);
      if (!res.ok) throw new Error('清单请求失败（HTTP ' + res.status + '）');
      const rig = await res.json();
      if (!rig || rig.format !== 'custom-2d-mesh-rig-v1') {
        throw new Error('不是 custom-2d-mesh-rig-v1 清单');
      }
      app.stage.rigCanvasWidth = rig.canvasWidth || 876;
      app.stage.rigCanvasHeight = rig.canvasHeight || 1168;
      layout();

      const recs = [];
      const byId = Object.create(null);
      for (let index = 0; index < rig.parts.length; index += 1) {
        const part = rig.parts[index];
        const bounds = part.bounds || { x: 0, y: 0, w: 0, h: 0 };
        const pivot = part.pivot || { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 };
        const cols = Math.max(1, part.meshCols || 1);
        const rows = Math.max(1, part.meshRows || 1);

        const verts = [];
        const uvs = [];
        const idx = [];
        for (let r = 0; r <= rows; r += 1) {
          for (let c = 0; c <= cols; c += 1) {
            verts.push(bounds.x + (c / cols) * bounds.w - pivot.x, bounds.y + (r / rows) * bounds.h - pivot.y);
            uvs.push(c / cols, r / rows);
          }
        }
        for (let r = 0; r < rows; r += 1) {
          for (let c = 0; c < cols; c += 1) {
            const a = r * (cols + 1) + c;
            const b = a + 1;
            const d = a + cols + 1;
            const e = d + 1;
            idx.push(a, b, d, b, e, d);
          }
        }

        let texture = null;
        try { texture = await PIXI.Assets.load(resolvePartPath(modelUrl, part.path)); }
        catch (loadErr) { texture = PIXI.Texture.from(resolvePartPath(modelUrl, part.path)); }

        const mesh = new PIXI.SimpleMesh(texture, verts, uvs, idx);
        mesh.zIndex = typeof part.zIndex === 'number' ? part.zIndex : 0;
        mesh.visible = part.defaultVisible !== false;
        root.addChild(mesh);

        const rec = {
          part, mesh, pivot,
          parentWorld: matIdentity(),
          angle: 0,
          px: 0, py: 0,
          physics: part.physics || null,
          spring: part.physics ? { x: 0, v: 0, phase: index * 1.37 } : null,
        };
        recs.push(rec);
        byId[part.id] = rec;
      }

      const nodeWorld = (parent) => {
        if (!parent || parent === 'root') return matIdentity();
        if (parent === 'body') return bodyWorld;
        if (parent === 'head') return headWorld;
        const rec = byId[parent];
        return rec ? rec.parentWorld : matIdentity();
      };

      let bodyWorld = matIdentity();
      let headWorld = matIdentity();
      let prevYaw = 0;

      const step = (dtMs, tSec) => {
        const dt = Math.min(dtMs / 60, 0.05); // Pixi ticker delta 以帧为单位
        const target = EXPRESSION_TARGETS[state.expression] || EXPRESSION_TARGETS.neutral;
        const k = 1 - Math.pow(0.002, dt);
        Object.keys(target).forEach((key) => {
          params[key] += ((target[key] ?? BASE_PARAMS[key]) - params[key]) * k;
        });
        if (state.speaking) {
          params.mouthOpen = Math.max(
            params.mouthOpen,
            Math.min(0.95, 0.2 + Math.abs(Math.sin(tSec * 14)) * (0.35 + state.speechLevel * 0.4))
          );
        }

        const hp = rig.headPivot || { x: app.stage.rigCanvasWidth / 2, y: 240 };
        const bp = rig.bodyPivot || { x: app.stage.rigCanvasWidth / 2, y: app.stage.rigCanvasHeight * 0.5 };
        const yawVel = (params.headYaw - prevYaw) / Math.max(dt, 0.001);
        prevYaw = params.headYaw;

        bodyWorld = matMul(matMul(matTranslate(bp.x, bp.y), matRotate(0.02 * Math.sin(tSec * 1.2))), matTranslate(-bp.x, -bp.y));
        const rollEff = clamp(params.headRoll + params.headYaw * 0.5, -0.6, 0.6);
        headWorld = matMul(
          bodyWorld,
          matMul(
            matMul(matTranslate(hp.x + params.headYaw * 46, hp.y + params.headPitch * 30), matRotate(rollEff)),
            matTranslate(-hp.x, -hp.y)
          )
        );

        for (let i = 0; i < recs.length; i += 1) {
          const rec = recs[i];
          const parentM = nodeWorld(rec.part.parent);
          const at = matApply(parentM, rec.pivot.x, rec.pivot.y);
          let ox = 0, oy = 0, rot = 0;

          if (rec.physics) {
            const s = rec.spring;
            const p = rec.physics;
            const omega = Math.sqrt(p.stiffness) * 0.9;
            const drive = clamp(yawVel, -4, 4) * (p.amp || 1) * 1.4 + Math.sin(tSec * 1.3 + s.phase) * 0.06 * (p.amp || 1);
            s.v += (-p.stiffness * 0.12 * s.x - p.damping * 0.35 * s.v + drive) * dt * omega;
            s.x = clamp(s.x + s.v * dt * omega, -8, 8);
            ox += s.x;
            oy += s.x * 0.25;
            rot += s.x * 0.004;
          }

          const parentRot = Math.atan2(parentM[1], parentM[0]);
          rec.angle = parentRot + rot;
          rec.px = at[0] + ox;
          rec.py = at[1] + oy;
          rec.parentWorld = matMul(parentM, matTranslate(ox, oy));
          rec.mesh.rotation = rec.angle;
          rec.mesh.position.set(rec.px, rec.py);
        }

        // 部件级参数：眼动 / 闭眼 / 嘴部。
        const openL = clamp(params.eyeOpenL, 0.02, 1.1);
        const openR = clamp(params.eyeOpenR, 0.02, 1.1);
        const smile = clamp(params.mouthSmile, -1, 1);
        const mouthOpen = clamp(params.mouthOpen, 0, 1);
        for (let i = 0; i < recs.length; i += 1) {
          const rec = recs[i];
          const id = String(rec.part.id || '');
          const cat = String(rec.part.category || '');
          if (cat === 'eye_l' || id.indexOf('eye_white_l') === 0 || id === 'eyelash_l' || id === 'iris_l' || id === 'eye_highlight_l') {
            rec.mesh.scale.y = openL;
          } else if (cat === 'eye_r' || id.indexOf('eye_white_r') === 0 || id === 'eyelash_r' || id === 'iris_r' || id === 'eye_highlight_r') {
            rec.mesh.scale.y = openR;
          }
          if (id === 'iris_l' || id === 'iris_r' || id === 'eye_highlight_l' || id === 'eye_highlight_r') {
            rec.mesh.position.x += params.eyeLookX * 8;
            rec.mesh.position.y += params.eyeLookY * 7;
          }
          if (id === 'eye_closed_l') rec.mesh.visible = openL < 0.45;
          if (id === 'eye_closed_r') rec.mesh.visible = openR < 0.45;
          if (id.indexOf('mouth_open') === 0 || id === 'mouth_interior' || id === 'mouth_teeth' || id === 'mouth_tongue') {
            rec.mesh.visible = mouthOpen > 0.04;
            rec.mesh.scale.y = Math.max(0.2, mouthOpen);
            rec.mesh.alpha = clamp(mouthOpen * 1.6, 0, 1);
          }
          if (id === 'mouth_closed') {
            rec.mesh.visible = mouthOpen < 0.9;
            rec.mesh.alpha = clamp(1 - mouthOpen, 0, 1);
          }
          if (cat === 'face' && id.indexOf('mouth') === 0) {
            rec.mesh.position.y -= smile * 3;
          }
        }
      };

      app.ticker.add((delta) => step(delta, app.ticker.lastTime / 1000));
      statusEl.style.display = 'none';

      window.addEventListener('resize', () => {
        app.renderer.resize(window.innerWidth, window.innerHeight);
        layout();
      });
    };

    buildStage().catch((err) => {
      statusEl.textContent = '2D 网格绑定舞台加载失败：' + ((err && err.message) ? err.message : String(err)) + '。请确认 RIG 清单与 parts/ 贴图均已随包导入。';
    });
  } catch (err) {
    statusEl.textContent = '2D 网格绑定引擎启动失败（需联网拉取 PixiJS）：' + ((err && err.message) ? err.message : String(err));
  }
</script>
</body>
</html>`;
  }

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: transparent; color: #e2e8f0; font-family: system-ui, sans-serif; }
  #status { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 12px; text-align: center; padding: 12px; opacity: 0.8; pointer-events: none; line-height: 1.6; }
  canvas { display: block; width: 100%; height: 100%; }
</style>
<script src="https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/pixi.js@6.5.10/dist/browser/pixi.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/pixi-live2d-display@0.4.0/dist/cubism4.min.js"></script>
</head>
<body>
<div id="status">正在按需加载 Live2D 舞台（${params.characterName.replace(/</g, '&lt;')}）…</div>
<script type="module">
  const statusEl = document.getElementById('status');
  const modelUrl = ${safeUrl};
  const charName = ${safeName};
  const state = { expression: 'neutral', speaking: false, speechLevel: 0 };

  window.addEventListener('message', (ev) => {
    if (ev.data && ev.data.type === 'starlore-stage-state') {
      state.expression = ev.data.expression || 'neutral';
      state.speaking = Boolean(ev.data.speaking);
      state.speechLevel = Number(ev.data.speechLevel || 0);
    }
  });

  const EXPRESSION_CANDIDATES = {
    happy: ['happy', 'smile', 'fun', 'joy'],
    sad: ['sad', 'cry', 'grieve'],
    angry: ['angry', 'rage'],
    relaxed: ['relaxed', 'relax', 'normal', 'idle'],
    surprised: ['surprised', 'surprise', 'shocked'],
  };

  let model = null;
  let knownExpressions = [];
  let mouthParamOk = false;

  function layoutModel() {
    if (!model) return;
    const width = window.innerWidth;
    const height = window.innerHeight;
    let canvasW = 0;
    let canvasH = 0;
    try {
      const info = model.internalModel && (model.internalModel.coreModel
        ? model.internalModel.coreModel.canvasinfo
        : model.internalModel.canvasinfo);
      if (info && info.CanvasWidth && info.PixelsPerUnit) {
        canvasW = info.CanvasWidth / info.PixelsPerUnit;
        canvasH = info.CanvasHeight / info.PixelsPerUnit;
      }
    } catch (err) { /* 退回包围盒尺寸 */ }
    if (!canvasW || !canvasH) {
      canvasW = model.width;
      canvasH = model.height;
    }
    const scale = canvasW && canvasH ? Math.min(width / canvasW, height / canvasH) * 0.9 : 0.4;
    model.scale.set(scale);
    model.position.set(width / 2, height * 0.96);
  }

  function applyExpression(name) {
    if (!model || knownExpressions.length === 0) return;
    const candidates = EXPRESSION_CANDIDATES[name] || [];
    const found = candidates.find((c) => knownExpressions.indexOf(c) !== -1);
    if (!found) return;
    try { model.expressionManager.setExpression(found); } catch (err) { /* 忽略缺失表情 */ }
  }

  function applyMouth(t) {
    if (!model || !mouthParamOk) return;
    const value = state.speaking
      ? Math.min(1, 0.3 + Math.abs(Math.sin(t * 14)) * (0.4 + state.speechLevel * 0.4))
      : 0;
    try { model.internalModel.setParameterValueById('ParamMouthOpenY', value); } catch (err) { /* 参数不存在 */ }
  }

  try {
    if (!window.Live2DCubismCore) throw new Error('Live2D Cubism Core 未加载（需联网或检查网络）。');
    if (!window.PIXI) throw new Error('PixiJS 未加载（需联网或检查网络）。');
    if (!PIXI.live2d || !PIXI.live2d.Live2DModel) throw new Error('pixi-live2d-display 未加载。');

    const app = new PIXI.Application({
      backgroundColor: 0x000000,
      backgroundAlpha: 0,
      antialias: true,
      width: window.innerWidth,
      height: window.innerHeight,
      autoStart: true,
    });
    document.body.appendChild(app.view);
    app.ticker.add((delta) => {
      if (!model) return;
      try { model.update(delta); } catch (err) { /* 单帧更新异常不致命 */ }
      applyExpression(state.expression);
      applyMouth(app.ticker.lastTime / 1000);
    });

    const loaded = await PIXI.live2d.Live2DModel.from(modelUrl, { autoUpdate: false });
    model = loaded;
    app.stage.addChild(model);
    try {
      knownExpressions = Array.from(
        (model.expressionManager && model.expressionManager.getExpressionNames) ? model.expressionManager.getExpressionNames() : []
      );
    } catch (err) { knownExpressions = []; }
    try { model.internalModel.setParameterValueById('ParamMouthOpenY', 0); mouthParamOk = true; } catch (err) { mouthParamOk = false; }
    layoutModel();
    applyExpression(state.expression);
    statusEl.style.display = 'none';

    window.addEventListener('resize', () => {
      app.renderer.resize(window.innerWidth, window.innerHeight);
      layoutModel();
    });
  } catch (err) {
    statusEl.textContent = 'Live2D 舞台加载失败：' + ((err && err.message) ? err.message : String(err)) + '。请确认模型地址可访问且为 *.model3.json。';
  }
</script>
</body>
</html>`;
}
