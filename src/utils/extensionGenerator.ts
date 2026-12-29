import type {
  ApiConfig,
  Character,
  StarloreExtension,
  Worldbook,
} from '../types/index.ts';
import { parseExtensionJson } from './extensionRegistry.ts';
import { renderBridgeApiPrompt } from './sandboxBridge.ts';
import { requestTaskChatCompletion } from './sidecarClient.ts';

const SYSTEM_PROMPT = `你是「星语剧场（Starlore）」的沙盒扩展面板生成器（Manifest v2 / Bridge v2）。
你的任务是根据用户描述与当前角色/世界观，生成一个可直接在无同源沙盒 iframe 中运行的 HTML/CSS/JS 扩展包（JSON 格式）。

【沙盒 API 规范（window.Starlore）】
沙盒内已注入 window.Starlore（getSessionInfo / storage* / toast / dialog 为异步 Promise，其余为同步方法）：
${renderBridgeApiPrompt()}

【样式、状态回传与安全硬性要求】
1. 严禁引用任何外部 CDN/字体/脚本 URL，所有 CSS 与 JS 必须内联在 html 字符串中；不要使用 alert()/confirm()/prompt()（改用 window.Starlore.toast / dialog 或内联表单）。
2. 背景保持透明（body 默认已同步主站文字颜色与字体），卡片容器使用半透明边框 rgba(148,163,184,0.28) 和 rgba(148,163,184,0.08) 底色，同时兼容深色与浅色主题。
3. 布局紧凑，适配手机与窄侧栏（宽度 ~300px），交互按钮有明确的点击反馈。
4. 复杂结构化数据（如多格行囊/装备表/日志）优先存入 window.Starlore.storageSet / storageGet（私有 KV，不占存档与上下文）；若希望用户在面板里的 0 Token 本地操作下一轮自动对 AI 可见，把 ≤100 字的精简状态摘要写入 window.Starlore.setVar('ext_ctx:<模块名>', '...')，并申请 "vars:write:ext_ctx:"（或 "vars:write"）权限——主对话会自动注入该摘要，无需每次点击都调用 sendDirective。
5. 仅申请实际用到的最小权限（可按需选用 "vars:read"、"vars:write"、"vars:write:<prefix>"、"storage:read"、"storage:write"、"world:read"、"cast:read"、"session:read"、"directive:send"、"ui:toast"、"ui:dialog"、"room:read"）。
6. 默认挂载到 "side-panel"；若用户明确要求输入栏快捷条或消息底部卡片，可设 "slots": ["composer-bar"] 或 ["message-footer"]。

【输出格式】
只输出一个合法 JSON 对象，不要附加解释文字，格式如下：
{
  "manifestVersion": 2,
  "name": "扩展名称",
  "version": "1.0.0",
  "description": "一句话说明功能",
  "slots": ["side-panel"],
  "permissions": ["vars:read", "vars:write:ext_ctx:"],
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
