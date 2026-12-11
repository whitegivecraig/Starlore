import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDiagnosticsText,
  buildFeedbackMarkdown,
  buildIssueTitle,
  buildIssueUrl,
  browserLabel,
  GITHUB_ISSUES_URL,
  isOnline,
  platformLabel,
  suggestFeedbackFileName,
} from '../src/utils/feedback.ts';
import type { ApiConfig } from '../src/types/index.ts';

function makeApiConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    baseUrl: 'https://secret-relay.example.com/v1',
    apiKey: 'sk-should-never-leak',
    model: 'deepseek-chat',
    temperature: 0.75,
    maxTokens: 1200,
    contextWindow: 32,
    systemDirective: '',
    enableRag: true,
    innerThought: false,
    autoWorldState: true,
    sidecar: {
      enabled: true,
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKey: 'sk-sidecar-secret',
      model: 'qwen2.5-7b',
      tasks: { summary: false },
    },
    ...overrides,
  };
}

test('feedback: 脱敏环境信息包含排错必需字段，且绝不泄露密钥 / 地址 / 聊天内容', () => {
  const text = buildDiagnosticsText({
    apiConfig: makeApiConfig(),
    stageMode: 'vn',
    sessionCount: 3,
  });

  assert.match(text, /【星语剧场 · 脱敏环境信息】/);
  assert.match(text, /版本：v/);
  assert.match(text, /平台：Web 网页版/);
  assert.match(text, /协议：OpenAI 兼容/);
  assert.match(text, /模型：deepseek-chat/);
  assert.match(text, /RAG 历史检索：开启/);
  assert.match(text, /旁路小模型：开启（1 项任务已单独关闭）/);
  assert.match(text, /导演独白：关闭 \/ 世界账本演化：开启/);
  assert.match(text, /舞台模式：VN 视觉小说/);
  assert.match(text, /本地存档：3 个/);
  assert.match(text, /已剔除 API Key/);

  // 关键红线：密钥、接口地址、旁路模型地址都不能出现
  assert.equal(text.includes('sk-should-never-leak'), false);
  assert.equal(text.includes('sk-sidecar-secret'), false);
  assert.equal(text.includes('secret-relay.example.com'), false);
  assert.equal(text.includes('127.0.0.1'), false);
});

test('feedback: 未配置模型与各开关缺省时给出可读的默认值', () => {
  const text = buildDiagnosticsText({
    apiConfig: makeApiConfig({ model: '  ', enableRag: false, autoWorldState: false, sidecar: undefined }),
  });
  assert.match(text, /模型：未配置/);
  assert.match(text, /RAG 历史检索：关闭/);
  assert.match(text, /旁路小模型：关闭/);
  assert.match(text, /世界账本演化：关闭/);
  assert.match(text, /舞台模式：对话流/);
  assert.equal(text.includes('本地存档'), false);
});

test('feedback: 平台与浏览器探测在无 DOM 环境安全降级', () => {
  assert.equal(platformLabel(), 'Web 网页版');
  assert.equal(browserLabel(), '未知环境');
});

test('feedback: Issue 链接预填模板、标签与标题（版本号 + 平台）', () => {
  const bugUrl = buildIssueUrl({ kind: 'bug', title: buildIssueTitle('bug', '连不上接口') });
  assert.ok(bugUrl.startsWith(GITHUB_ISSUES_URL));

  const bug = new URL(bugUrl);
  assert.equal(bug.searchParams.get('template'), 'bug_report.yml');
  assert.equal(bug.searchParams.get('labels'), 'bug');
  const title = bug.searchParams.get('title') ?? '';
  assert.ok(title.startsWith('[Bug] · v'));
  assert.ok(title.includes('Web 网页版'));
  assert.ok(title.endsWith('连不上接口'));

  const feature = new URL(buildIssueUrl({ kind: 'feature', body: '  想要 X 功能  ' }));
  assert.equal(feature.searchParams.get('template'), 'feature_request.yml');
  assert.equal(feature.searchParams.get('labels'), 'enhancement');
  assert.equal(feature.searchParams.get('body'), '想要 X 功能');

  // 标题 / 正文为空时不写入空参数
  const bare = new URL(buildIssueUrl({ kind: 'feature', title: '   ' }));
  assert.equal(bare.searchParams.has('title'), false);
  assert.equal(bare.searchParams.has('body'), false);

  assert.equal(buildIssueTitle('feature'), '[Feature] · v0.2.0 · Web 网页版');
});

test('feedback: 离线反馈模板包含完整章节且仍不泄露敏感信息', () => {
  const diagnostics = buildDiagnosticsText({ apiConfig: makeApiConfig(), stageMode: 'chat' });
  const markdown = buildFeedbackMarkdown({
    kind: 'bug',
    title: buildIssueTitle('bug', '发送后报错'),
    diagnostics,
    detail: '点击发送就弹错',
  });

  assert.match(markdown, /^# \[Bug\] · v/);
  assert.match(markdown, /## 运行形态\nWeb 网页版/);
  assert.match(markdown, /## 脱敏环境信息\n```text/);
  assert.match(markdown, /模型：deepseek-chat/);
  assert.match(markdown, /## 问题描述\n点击发送就弹错/);
  assert.match(markdown, /## 复现步骤\n1\./);
  // 离线模板同样遵守脱敏红线
  assert.equal(markdown.includes('sk-should-never-leak'), false);
  assert.equal(markdown.includes('secret-relay.example.com'), false);

  const feature = buildFeedbackMarkdown({
    kind: 'feature',
    title: '[Feature] 测试',
    diagnostics,
  });
  assert.match(feature, /## 想解决的痛点/);
  assert.match(feature, /## 期望的实现方式/);
  assert.match(feature, /（请补充：在什么场景下觉得不便）/);
});

test('feedback: 离线判定与导出文件名（Windows 安全字符）', () => {
  // Node 环境没有 navigator.onLine，按在线处理，避免误伤真实浏览器
  assert.equal(isOnline(), true);

  assert.match(suggestFeedbackFileName('bug'), /^starlore-bug-\d{8}-\d{4}\.md$/);
  assert.match(
    suggestFeedbackFileName('feature', new Date(2026, 0, 2, 3, 4)),
    /^starlore-feature-20260102-0304\.md$/
  );
});
