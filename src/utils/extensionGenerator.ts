import type {
  ApiConfig,
  Character,
  StarloreExtension,
  Worldbook,
} from '../types/index.ts';
import { parseExtensionJson } from './extensionRegistry.ts';
import { requestTaskChatCompletion } from './sidecarClient.ts';

const SYSTEM_PROMPT = `你是「星语剧场（Starlore）」的沙盒扩展面板生成器。
你的任务是根据用户描述与当前角色/世界观，生成一个可直接在无同源沙盒 iframe 中运行的 HTML/CSS/JS 侧栏扩展包（JSON 格式）。

【沙盒 API 规范（window.Starlore）】
沙盒内已注入 window.Starlore（所有方法均返回 Promise）：
- window.Starlore.getVars() -> Promise<Record<string, string | number>>（需要 vars:read）
- window.Starlore.setVar(key, value) -> Promise<void>（需要 vars:write）
- window.Starlore.getSessionInfo() -> Promise<{ sessionId, title, characterName, personaName, messageCount }>（需要 session:read）
- window.Starlore.sendDirective(text) -> Promise<void>（需要 directive:send，主动向剧情发送一条旁白指令）
- window.Starlore.getRoomInfo() -> Promise<{ active, phase, onlineCount, beat }>（需要 room:read，只读公开房间状态，beat 为 daily/foreshadow/conflict/climax 或 null）
- window.Starlore.onRoomChange(fn)（需要 room:read，订阅房间状态变化）
- 页面也可监听 window.addEventListener('starlore:vars', (e) => { /* e.detail 为最新变量对象 */ })

【样式与安全硬性要求】
1. 严禁引用任何外部 CDN/字体/脚本 URL，所有 CSS 与 JS 必须内联在 html 字符串中。
2. 背景保持透明（body 默认已同步主站文字颜色与字体），卡片容器使用半透明边框 rgba(148,163,184,0.28) 和 rgba(148,163,184,0.08) 底色，同时兼容深色与浅色主题。
3. 布局紧凑，适配手机与窄侧栏（宽度 ~300px），交互按钮有明确的点击反馈。
4. 仅申请实际用到的最小权限（从 ["vars:read", "vars:write", "session:read", "directive:send", "room:read"] 中选择）。

【输出格式】
只输出一个合法 JSON 对象，不要附加解释文字，格式如下：
{
  "name": "扩展名称",
  "version": "1.0.0",
  "description": "一句话说明功能",
  "permissions": ["vars:read"],
  "html": "<style>...</style><div id='app'>...</div><script>...</script>"
}`;

function extractJsonObject(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return cleaned.slice(firstBrace, lastBrace + 1);
  }
  return cleaned;
}

export async function generateExtensionFromContext(params: {
  apiConfig: ApiConfig;
  requirement: string;
  character?: Character;
  worldbook?: Worldbook;
  variables?: Record<string, string | number>;
  currentExtension?: StarloreExtension | null;
  signal?: AbortSignal;
}): Promise<StarloreExtension> {
  const {
    apiConfig,
    requirement,
    character,
    worldbook,
    variables,
    currentExtension,
    signal,
  } = params;

  const varEntries = Object.entries(variables ?? {}).slice(0, 20);
  const contextLines: string[] = [
    `用户需求：${requirement.trim()}`,
  ];
  if (character) {
    contextLines.push(
      `当前主角：${character.name}（${character.tagline || '无副标题'}）`
    );
    if (character.scenario) {
      contextLines.push(`场景背景：${character.scenario.slice(0, 220)}`);
    }
  }
  if (worldbook) {
    contextLines.push(`绑定世界观：${worldbook.name}`);
  }
  if (varEntries.length > 0) {
    contextLines.push(
      `当前存档已有 MVU 变量：${JSON.stringify(Object.fromEntries(varEntries))}`
    );
  } else {
    contextLines.push('当前存档暂无 MVU 变量，可自行设计常用键名（如 hp, gold, sanity 等）。');
  }
  if (currentExtension) {
    contextLines.push(
      `请在此已有扩展基础上按用户需求修改优化：\n名称：${currentExtension.name}\n权限：${JSON.stringify(currentExtension.permissions)}\nHTML：\n${currentExtension.html.slice(0, 3500)}`
    );
  }

  const raw = await requestTaskChatCompletion({
    apiConfig,
    task: 'extensionGen',
    temperature: 0.45,
    maxTokens: 2200,
    signal,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: contextLines.join('\n\n') },
    ],
  });

  const jsonStr = extractJsonObject(raw);
  return parseExtensionJson(jsonStr);
}
