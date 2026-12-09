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
  type: 'vrm' | 'live2d';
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

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; background: transparent; color: #e2e8f0; font-family: system-ui, sans-serif; font-size: 12px; text-align: center; padding: 12px; box-sizing: border-box; }
  .pill { margin-top: 8px; padding: 3px 10px; border-radius: 999px; background: rgba(99,102,241,0.18); font-size: 11px; }
</style>
</head>
<body>
  <div id="title">Live2D 舞台适配器 · ${params.characterName.replace(/</g, '&lt;')}</div>
  <div id="url" style="opacity:.65;word-break:break-all;margin-top:4px;"></div>
  <div id="state" class="pill">等待状态同步…</div>
  <script>
    var charName = ${safeName};
    document.getElementById('url').textContent = ${safeUrl} || '未填写 .model3.json 地址';
    window.addEventListener('message', function(ev) {
      if (ev.data && ev.data.type === 'starlore-stage-state') {
        var s = ev.data;
        document.getElementById('state').textContent =
          charName + ' · 表情: ' + (s.expression || 'neutral') + (s.speaking ? ' · 正在说话' : '');
      }
    });
  </script>
</body>
</html>`;
}
