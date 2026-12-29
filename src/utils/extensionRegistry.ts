import type { ExtensionPermission, StarloreExtension } from '../types/index.ts';
import {
  diffExtensionPermissions,
  isVarWriteAllowed,
  normalizeExtensionManifest,
  normalizeMountSlots,
  normalizePermissionsV2,
  type ExtensionManifestV2,
  type ExtensionMountSlot,
  type ExtensionPermissionDiff,
  type ExtensionPermissionV2,
} from './extensionManifestV2.ts';
import { uid } from './id.ts';

export {
  diffExtensionPermissions,
  isVarWriteAllowed,
  normalizeExtensionManifest,
  type ExtensionManifestV2,
  type ExtensionMountSlot,
  type ExtensionPermissionDiff,
  type ExtensionPermissionV2,
};

export const ALL_EXTENSION_PERMISSIONS: ExtensionPermission[] = [
  'vars:read',
  'vars:write',
  'session:read',
  'directive:send',
  'room:read',
];

export const PERMISSION_LABELS: Record<ExtensionPermission, { label: string; desc: string }> = {
  'vars:read': { label: '读取变量', desc: '读取当前存档的 MVU 变量与好感度状态' },
  'vars:write': { label: '修改变量', desc: '写入或更新当前存档的变量（如道具数量、状态值）' },
  'session:read': { label: '读取会话摘要', desc: '获取当前角色名、面具名与最新消息预览（不含 API Key）' },
  'directive:send': { label: '发送旁白指令', desc: '允许扩展按钮主动触发剧情旁白（如使用道具）' },
  'room:read': {
    label: '读取房间状态',
    desc: '读取公开联机房间状态（是否在房 / 在线人数 / 当前节拍），不含私密剧情内容',
  },
};

const PERMISSION_SET = new Set<string>(ALL_EXTENSION_PERMISSIONS);

export function hasExtensionPermission(
  permissions: readonly string[] | undefined,
  perm: ExtensionPermission | ExtensionPermissionV2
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
  return parseExtensionInput(rawText);
}

/**
 * 兼容多种插件导入格式：
 * 1. Starlore 扩展 JSON（支持 { name, html }，也兼容 display_name/title 及 template+style+script 拆分字段）
 * 2. 单文件 HTML / HTM 片段（自动提取 <title> 与能力需求）
 */
export function parseExtensionInput(rawText: string, fileName?: string): StarloreExtension {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('扩展内容不能为空');
  }

  // 检测单文件 HTML / 片段
  if (trimmed.startsWith('<')) {
    const titleMatch = trimmed.match(/<title[^>]*>([^<]+)<\/title>/i);
    const fallbackName = fileName
      ? fileName.replace(/\.(html?|txt)$/i, '').trim()
      : '';
    const name = (titleMatch?.[1] || fallbackName || '自定义 HTML 扩展').trim();
    const detectedPerms: ExtensionPermission[] = ['vars:read', 'vars:write', 'session:read'];
    if (/(?:sendDirective|triggerSlash)\s*\(/.test(trimmed)) {
      detectedPerms.push('directive:send');
    }
    if (/(?:getRoomInfo|onRoomChange)\s*\(/.test(trimmed)) {
      detectedPerms.push('room:read');
    }
    const extraPerms: ExtensionPermissionV2[] = [];
    if (/(?:getWorldState)\s*\(/.test(trimmed)) extraPerms.push('world:read');
    if (/(?:getCast)\s*\(/.test(trimmed)) extraPerms.push('cast:read');
    if (/(?:storageGet|storage\.get)\s*\(/.test(trimmed)) extraPerms.push('storage:read');
    if (/(?:storageSet|storageDelete|storage\.(?:set|delete))\s*\(/.test(trimmed)) extraPerms.push('storage:write');
    if (/(?:\btoast|ui\.toast)\s*\(/.test(trimmed)) extraPerms.push('ui:toast');
    if (/(?:\bdialog|ui\.dialog)\s*\(/.test(trimmed)) extraPerms.push('ui:dialog');
    if (/(?:busPublish|bus\.pub)\s*\(/.test(trimmed)) extraPerms.push('bus:pub');
    if (/(?:busSubscribe|bus\.sub)\s*\(/.test(trimmed)) extraPerms.push('bus:sub');
    return {
      id: uid('ext'),
      name,
      version: '1.0.0',
      description: fileName ? `从 ${fileName} 导入的 HTML 沙盒扩展` : '单文件 HTML 沙盒扩展',
      mount: 'side-panel',
      enabled: true,
      permissions: [...detectedPerms, ...extraPerms] as ExtensionPermission[],
      html: trimmed,
      updatedAt: Date.now(),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('扩展包既不是合法的 JSON，也不是以 < 开头的 HTML 片段');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('扩展包根节点必须是 JSON 对象');
  }

  const obj = parsed as Record<string, unknown>;
  const pickStr = (...keys: string[]) => {
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };

  const name = pickStr('name', 'display_name', 'title');
  let html = pickStr('html', 'template');
  const style = pickStr('style', 'css');
  const script = pickStr('script', 'js');
  if (!html && (style || script)) {
    html = '<div></div>';
  }
  if (html && (style || script)) {
    const styleBlock = style ? `<style>\n${style}\n</style>\n` : '';
    const scriptBlock = script ? `\n<script>\n${script}\n</script>` : '';
    html = `${styleBlock}${html}${scriptBlock}`;
  }

  if (!name) throw new Error('扩展包缺少 name（或 display_name / title）字段');
  if (!html) throw new Error('扩展包缺少 html（或 template / script）字段');

  const isV2 = obj.manifestVersion === 2;
  const slots = isV2 || Array.isArray(obj.slots) || typeof obj.mount === 'string'
    ? normalizeMountSlots(obj.slots, obj.mount)
    : (['side-panel'] as ExtensionMountSlot[]);
  const permissions = normalizePermissionsV2(obj.permissions) as ExtensionPermission[];

  const result = {
    ...(isV2 ? { manifestVersion: 2 as const } : {}),
    id: pickStr('id') || uid('ext'),
    name,
    version: pickStr('version') || '1.0.0',
    description: pickStr('description', 'desc'),
    author: pickStr('author') || undefined,
    mount: slots[0] ?? 'side-panel',
    ...(Array.isArray(obj.slots) ? { slots } : {}),
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
    permissions,
    html,
    updatedAt: Date.now(),
  };
  return result as StarloreExtension;
}

export function exportExtensionJson(ext: StarloreExtension): string {
  const extV2 = ext as StarloreExtension & { manifestVersion?: number; slots?: ExtensionMountSlot[] };
  return JSON.stringify(
    {
      ...(extV2.manifestVersion === 2 ? { manifestVersion: 2 } : {}),
      id: ext.id,
      name: ext.name,
      version: ext.version,
      description: ext.description,
      author: ext.author,
      mount: ext.mount,
      ...(Array.isArray(extV2.slots) && extV2.slots.length > 0 ? { slots: extV2.slots } : {}),
      permissions: ext.permissions,
      html: ext.html,
    },
    null,
    2
  );
}

export const STARTER_EXTENSION_TEMPLATE = `<title>我的状态小面板</title>
<div style="font-size:12px;display:flex;justify-content:space-between;align-items:center;gap:8px">
  <span id="info">载入中…</span>
  <button onclick="Starlore.sendDirective('查看随身状态')" style="padding:3px 8px;border-radius:6px;border:1px solid var(--border);background:var(--surface);color:var(--fg);cursor:pointer">触发旁白</button>
</div>
<script>
  Starlore.getSessionInfo().then(function(info) {
    document.getElementById('info').textContent = info.characterName + ' · 好感 ' + info.affection;
  });
</script>`;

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
  .inp { flex: 1; min-width: 0; padding: 3px 6px; border-radius: 6px; border: 1px solid rgba(148,163,184,0.35); background: transparent; color: inherit; font-size: 11px; }
  .add-row { display: none; align-items: center; gap: 6px; }
  .add-row.open { display: flex; }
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
  <div id="add-row" class="add-row">
    <input id="add-input" class="inp" maxlength="40" placeholder="物品名称" />
    <button class="btn" onclick="confirmAdd()">确认</button>
    <button class="btn" onclick="closeAdd()">取消</button>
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
    // 沙箱未授予 allow-modals，弹窗输入会静默失败：改用内联输入框
    document.getElementById('add-row').classList.add('open');
    var input = document.getElementById('add-input');
    input.value = '';
    input.focus();
  }
  function closeAdd() {
    document.getElementById('add-row').classList.remove('open');
  }
  function confirmAdd() {
    var input = document.getElementById('add-input');
    var name = input.value;
    if (!name || !name.trim()) { input.focus(); return; }
    closeAdd();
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
