import type { ApiConfig } from '../types/index.ts';
import { detectClientPlatform, getAppVersion } from './appUpdater.ts';

/**
 * 一键反馈与脱敏诊断 · 纯逻辑层
 *
 * 只挑选「排错有用又不敏感」的字段：版本号、平台、浏览器、协议、模型名与几个开关，
 * 严格剔除 API Key、Base URL（含代理地址）以及任何聊天内容。
 */

export const GITHUB_REPO_URL = 'https://github.com/whitegivecraig/Starlore';
export const GITHUB_ISSUES_URL = `${GITHUB_REPO_URL}/issues/new`;

export type FeedbackKind = 'bug' | 'feature';

/** 平台展示名：与 Issue 模板里的三档运行形态保持一致 */
export function platformLabel(): string {
  switch (detectClientPlatform()) {
    case 'windows':
      return 'Windows 桌面端';
    case 'android':
      return 'Android 手机端';
    default:
      return 'Web 网页版';
  }
}

/** 浏览器 / WebView 名称与主版本号（取不到就退回「未知浏览器」） */
export function browserLabel(): string {
  if (typeof navigator === 'undefined') return '未知环境';
  const ua = navigator.userAgent || '';
  // Node / SSR 里也可能有 navigator，但没有浏览器 UA 特征
  if (!ua.trim() || !/Mozilla\//i.test(ua)) return '未知环境';
  const matchers: Array<[string, RegExp]> = [
    ['Edge', /Edg\/([\d.]+)/],
    ['Opera', /OPR\/([\d.]+)/],
    ['Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/],
    ['Chrome', /(?:Chrome|CriOS)\/([\d.]+)/],
    ['Safari', /Version\/([\d.]+).*Safari/],
  ];
  for (const [name, pattern] of matchers) {
    const hit = pattern.exec(ua);
    if (hit) return `${name} ${hit[1].split('.')[0]}`;
  }
  if (/Android/i.test(ua)) return 'Android WebView';
  return '未知浏览器';
}

const PROTOCOL_LABELS: Record<string, string> = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic 原生',
  gemini: 'Gemini 原生',
};

function protocolLabel(protocol?: string): string {
  const key = (protocol || 'openai').toLowerCase();
  return PROTOCOL_LABELS[key] ?? key;
}

function onOff(value: boolean): string {
  return value ? '开启' : '关闭';
}

export interface DiagnosticsInput {
  apiConfig: Pick<
    ApiConfig,
    'protocol' | 'model' | 'enableRag' | 'sidecar' | 'innerThought' | 'autoWorldState'
  >;
  /** 当前存档的舞台模式：vn 表示 VN 视觉小说 */
  stageMode?: 'chat' | 'vn';
  /** 本地存档数量，判断是不是数据量问题 */
  sessionCount?: number;
}

/**
 * 生成可直接贴进 Issue 的脱敏环境信息。
 * 注意：这里永远不读取 apiKey / baseUrl / proxyUrl，也不读取 messages。
 */
export function buildDiagnosticsText(input: DiagnosticsInput): string {
  const { apiConfig } = input;
  const sidecarTasks = apiConfig.sidecar?.tasks;
  const disabledTasks = sidecarTasks
    ? Object.entries(sidecarTasks).filter(([, enabled]) => enabled === false).length
    : 0;
  const model = (apiConfig.model || '').trim();

  const lines = [
    '【星语剧场 · 脱敏环境信息】',
    `版本：v${getAppVersion()}`,
    `平台：${platformLabel()}`,
    `浏览器：${browserLabel()}`,
    `协议：${protocolLabel(apiConfig.protocol)}`,
    `模型：${model || '未配置'}`,
    `RAG 历史检索：${onOff(apiConfig.enableRag !== false)}`,
    `旁路小模型：${onOff(apiConfig.sidecar?.enabled === true)}${
      disabledTasks > 0 ? `（${disabledTasks} 项任务已单独关闭）` : ''
    }`,
    `导演独白：${onOff(apiConfig.innerThought === true)} / 世界账本演化：${onOff(
      apiConfig.autoWorldState !== false
    )}`,
    `舞台模式：${input.stageMode === 'vn' ? 'VN 视觉小说' : '对话流'}`,
  ];
  if (typeof input.sessionCount === 'number') {
    lines.push(`本地存档：${input.sessionCount} 个`);
  }
  lines.push('（已剔除 API Key、接口地址与全部聊天内容）');
  return lines.join('\n');
}

/** 组装带预填标题 / 正文的 GitHub Issue 链接，并选中对应中文模板 */
export function buildIssueUrl(params: {
  kind: FeedbackKind;
  title?: string;
  body?: string;
}): string {
  const search = new URLSearchParams();
  search.set('template', params.kind === 'bug' ? 'bug_report.yml' : 'feature_request.yml');
  search.set('labels', params.kind === 'bug' ? 'bug' : 'enhancement');
  if (params.title?.trim()) search.set('title', params.title.trim());
  if (params.body?.trim()) search.set('body', params.body.trim());
  return `${GITHUB_ISSUES_URL}?${search.toString()}`;
}

/** 预填标题：自动带上版本号与平台，detail 用来补一句具体现象 */
export function buildIssueTitle(kind: FeedbackKind, detail?: string): string {
  const parts = [kind === 'bug' ? '[Bug]' : '[Feature]', `v${getAppVersion()}`, platformLabel()];
  const clean = (detail || '').trim();
  if (clean) parts.push(clean);
  return parts.join(' · ');
}

/** 当前是否在线：没有 navigator（Node / SSR）时按在线处理，避免误伤 */
export function isOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

/**
 * 离线兜底：生成完整的中文反馈正文（含脱敏环境信息与复现步骤占位），
 * 用户可以先复制或导出成 .md，等有网络时再贴进 GitHub Issue。
 */
export function buildFeedbackMarkdown(params: {
  kind: FeedbackKind;
  title: string;
  diagnostics: string;
  /** 具体现象 / 需求一句话，可缺省 */
  detail?: string;
}): string {
  const detail = (params.detail || '').trim();
  const common = [
    `# ${params.title.trim() || (params.kind === 'bug' ? '[Bug]' : '[Feature]')}`,
    '',
    '## 运行形态',
    platformLabel(),
    '',
    '## 脱敏环境信息',
    '```text',
    params.diagnostics.trim(),
    '```',
  ];
  const tail =
    params.kind === 'bug'
      ? [
          '',
          '## 问题描述',
          detail || '（请补充：发生了什么，以及原本期望看到什么）',
          '',
          '## 复现步骤',
          '1. ',
          '2. ',
          '3. ',
          '',
          '## 截图 / 报错日志',
          '（把截图拖到这里；控制台报错请先隐藏 API Key）',
        ]
      : [
          '',
          '## 想解决的痛点',
          detail || '（请补充：在什么场景下觉得不便）',
          '',
          '## 期望的实现方式',
          '',
          '## 补充信息',
          '（截图、参考实现或示例角色卡格式）',
        ];
  return [...common, ...tail].join('\n');
}

/** 离线导出用的文件名（不含冒号，Windows 可安全保存） */
export function suggestFeedbackFileName(kind: FeedbackKind, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
    now.getHours()
  )}${pad(now.getMinutes())}`;
  return `starlore-${kind === 'bug' ? 'bug' : 'feature'}-${stamp}.md`;
}
