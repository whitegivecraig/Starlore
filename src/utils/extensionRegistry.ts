import type { ExtensionPermission, StarloreExtension } from '../types/index.ts';
import { uid } from './id.ts';

export const ALL_EXTENSION_PERMISSIONS: ExtensionPermission[] = [
  'vars:read',
  'vars:write',
  'session:read',
  'directive:send',
];

export const PERMISSION_LABELS: Record<ExtensionPermission, { label: string; desc: string }> = {
  'vars:read': { label: '读取变量', desc: '读取当前存档的 MVU 变量与好感度状态' },
  'vars:write': { label: '修改变量', desc: '写入或更新当前存档的变量（如道具数量、状态值）' },
  'session:read': { label: '读取会话摘要', desc: '获取当前角色名、面具名与最新消息预览（不含 API Key）' },
  'directive:send': { label: '发送旁白指令', desc: '允许扩展按钮主动触发剧情旁白（如使用道具）' },
};

const PERMISSION_SET = new Set<string>(ALL_EXTENSION_PERMISSIONS);

export function hasExtensionPermission(
  permissions: ExtensionPermission[] | undefined,
  perm: ExtensionPermission
): boolean {
  return Array.isArray(permissions) && permissions.includes(perm);
}

export function normalizePermissions(raw: unknown): ExtensionPermission[] {
  if (!Array.isArray(raw)) return ['vars:read'];
  const list = raw.filter(
    (p): p is ExtensionPermission => typeof p === 'string' && PERMISSION_SET.has(p)
  );
  return list.length > 0 ? Array.from(new Set(list)) : ['vars:read'];
}

export function parseExtensionJson(rawText: string): StarloreExtension {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('扩展包不是合法的 JSON 格式');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('扩展包根节点必须是 JSON 对象');
  }

  const obj = parsed as Record<string, unknown>;
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  const html = typeof obj.html === 'string' ? obj.html.trim() : '';
  if (!name) throw new Error('扩展包缺少 name 字段');
  if (!html) throw new Error('扩展包缺少 html 字段');

  return {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : uid('ext'),
    name,
    version: typeof obj.version === 'string' && obj.version.trim() ? obj.version.trim() : '1.0.0',
    description: typeof obj.description === 'string' ? obj.description.trim() : '',
    author: typeof obj.author === 'string' ? obj.author.trim() || undefined : undefined,
    mount: 'side-panel',
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
    permissions: normalizePermissions(obj.permissions),
    html,
    updatedAt: Date.now(),
  };
}

export function exportExtensionJson(ext: StarloreExtension): string {
  return JSON.stringify(
    {
      id: ext.id,
      name: ext.name,
      version: ext.version,
      description: ext.description,
      author: ext.author,
      mount: ext.mount,
      permissions: ext.permissions,
      html: ext.html,
    },
    null,
    2
  );
}

export const BUILTIN_SAMPLE_EXTENSIONS: StarloreExtension[] = [
  {
    id: 'sample-rpg-bag',
    name: '随身行囊与状态面板（MIT 示例）',
    version: '1.0.0',
    description: '示范侧栏扩展：读写当前存档的金钱/体力/背包变量，并支持点击道具记录。',
    author: 'Starlore Team',
    mount: 'side-panel',
    enabled: false,
    permissions: ['vars:read', 'vars:write', 'session:read'],
    updatedAt: 1,
    html: `<style>
  .box { font-size: 12px; display: flex; flex-direction: column; gap: 8px; }
  .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .pill { padding: 3px 8px; border-radius: 999px; background: rgba(99,102,241,0.14); font-weight: 600; }
  .btn { padding: 3px 8px; border-radius: 6px; border: 1px solid rgba(148,163,184,0.35); background: transparent; color: inherit; cursor: pointer; font-size: 11px; }
  .btn:hover { background: rgba(148,163,184,0.15); }
  .items { display: flex; flex-wrap: wrap; gap: 6px; }
  .tag { padding: 2px 7px; border-radius: 6px; border: 1px solid rgba(148,163,184,0.28); font-size: 11px; }
</style>
<div class="box">
  <div class="row">
    <span id="scene-info">载入中…</span>
    <span class="pill">💰 <span id="gold">0</span></span>
  </div>
  <div class="row">
    <span>随身物品（变量：bag）</span>
    <div>
      <button class="btn" onclick="addGold(10)">+10 金币</button>
      <button class="btn" onclick="addItem()">+ 添加物品</button>
    </div>
  </div>
  <div id="bag-list" class="items"></div>
</div>
<script>
  function render(vars) {
    var gold = Number(vars.gold || 0);
    document.getElementById('gold').textContent = String(gold);
    var bagStr = String(vars.bag || '旧怀表,干粮');
    var list = bagStr.split(',').map(function(s){ return s.trim(); }).filter(Boolean);
    var el = document.getElementById('bag-list');
    el.innerHTML = list.length ? list.map(function(i){ return '<span class="tag">' + i.replace(/</g,'&lt;') + '</span>'; }).join('') : '<span style="opacity:.6">行囊空空如也</span>';
  }
  function addGold(delta) {
    var cur = Number((window.Starlore.getVars().gold) || 0);
    window.Starlore.setVar('gold', cur + delta);
  }
  function addItem() {
    var name = prompt('输入新增物品名称：');
    if (!name || !name.trim()) return;
    var cur = String(window.Starlore.getVars().bag || '旧怀表,干粮');
    var next = cur ? cur + ',' + name.trim() : name.trim();
    window.Starlore.setVar('bag', next);
  }
  window.Starlore.onVarsChange(render);
  if (window.Starlore.getSessionInfo) {
    window.Starlore.getSessionInfo(function(info) {
      document.getElementById('scene-info').textContent = info.characterName + ' · ' + info.personaName;
    });
  }
  render(window.Starlore.getVars());
</script>`,
  },
];
