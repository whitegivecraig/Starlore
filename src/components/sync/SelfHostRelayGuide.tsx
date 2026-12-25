/**
 * 应用内「3 分钟免费自建中转」折叠向导：
 * - Cloudflare Workers 官方一键部署按钮 + 一键复制二合一 Worker 源码（免翻 GitHub）
 * - Docker / NAS 单行命令（GHCR 多架构镜像，amd64 + arm64）
 * - Render 一键云容器部署（自动分配 HTTPS，避开 workers.dev 连通性问题）
 */

import React, { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  ExternalLink,
  Rocket,
  Server,
  Terminal,
} from 'lucide-react';
import allInOneWorkerCode from '../../../workers/all-in-one-worker.js?raw';
import { Button } from '../ui/index.ts';

export const CF_DEPLOY_URL =
  'https://deploy.workers.cloudflare.com/?url=https://github.com/whitegivecraig/Starlore/tree/main/workers';
export const RENDER_DEPLOY_URL =
  'https://render.com/deploy?repo=https://github.com/whitegivecraig/Starlore';
export const DEPLOY_DOCS_URL =
  'https://github.com/whitegivecraig/Starlore/blob/main/docs/deploy-relay.md';
export const GHCR_DOCKER_CMD =
  'docker run -d --name starlore-relay --restart unless-stopped -p 8099:8099 -v starlore_relay_data:/data -e PROXY_AUTH_TOKEN="替换为你的长随机口令" ghcr.io/whitegivecraig/starlore-relay:latest';

type GuideTab = 'cf' | 'docker' | 'render';

async function copyPlainText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export const SelfHostRelayGuide: React.FC<{ defaultOpen?: boolean }> = ({
  defaultOpen = false,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const [tab, setTab] = useState<GuideTab>('cf');
  const [copied, setCopied] = useState<'worker' | 'docker' | null>(null);

  const handleCopy = async (kind: 'worker' | 'docker', content: string) => {
    const ok = await copyPlainText(content);
    if (!ok) return;
    setCopied(kind);
    window.setTimeout(() => setCopied((cur) => (cur === kind ? null : cur)), 2000);
  };

  return (
    <div className="rounded-xl border border-line bg-inset/50 text-[11px] text-fg-muted">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors hover:text-fg"
        aria-expanded={open}
      >
        <span className="inline-flex items-center gap-1.5 font-medium text-fg">
          <Rocket className="h-3.5 w-3.5 shrink-0 text-accent" />
          没有自己的中转？3 分钟免费自建（同步 + 联机 + 跨域代理二合一）
        </span>
        {open ? (
          <ChevronUp className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
        )}
      </button>

      {open && (
        <div className="space-y-2.5 border-t border-line px-2.5 py-2.5">
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-surface p-0.5">
            {(
              [
                ['cf', 'Cloudflare 免费', Cloud],
                ['docker', 'Docker / NAS', Terminal],
                ['render', 'Render 云容器', Server],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium transition-colors ${
                  tab === id
                    ? 'bg-accent-soft text-accent'
                    : 'text-fg-subtle hover:bg-surface-hover hover:text-fg'
                }`}
              >
                <Icon className="h-3 w-3 shrink-0" />
                <span className="truncate">{label}</span>
              </button>
            ))}
          </div>

          {tab === 'cf' && (
            <div className="space-y-2 leading-relaxed">
              <div className="flex flex-wrap items-center gap-1.5">
                <a
                  href={CF_DEPLOY_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11px] font-medium text-accent-fg transition-opacity hover:opacity-90"
                >
                  <ExternalLink className="h-3 w-3" />
                  一键部署到 Cloudflare
                </a>
                <Button
                  size="xs"
                  variant="secondary"
                  icon={
                    copied === 'worker' ? (
                      <Check className="h-3 w-3 text-success-fg" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )
                  }
                  onClick={() => void handleCopy('worker', allInOneWorkerCode)}
                >
                  {copied === 'worker' ? '已复制 Worker 代码' : '复制二合一源码'}
                </Button>
              </div>
              <ol className="list-decimal space-y-1 pl-4 text-[10.5px] text-fg-subtle">
                <li>点「一键部署」登录 Cloudflare，自动创建并绑定 KV <code className="font-mono text-fg">SYNC_KV</code>（也可手动新建 Worker 后粘贴源码）。</li>
                <li>（可选）若 Web 端需要绕过模型跨域限制，在 Worker 变量里新增密钥 <code className="font-mono text-fg">PROXY_AUTH_TOKEN</code>，随后 API 设置里的代理地址填「Worker 域名<code className="font-mono text-fg">/llm-proxy</code>」。</li>
                <li>部署完把 Worker 域名贴回上方输入框点「测试连接 / 保存并测速」即可；发给好友的邀请链接会自动附带你的中转地址。</li>
              </ol>
            </div>
          )}

          {tab === 'docker' && (
            <div className="space-y-2 leading-relaxed">
              <p className="text-[10.5px] text-fg-subtle">
                适合 VPS / 群晖 / 飞牛 NAS（自动支持 x86_64 与 ARM64，免克隆仓库）：
              </p>
              <pre className="overflow-x-auto rounded-lg border border-line bg-surface p-2 font-mono text-[10px] leading-snug text-fg">
                {GHCR_DOCKER_CMD}
              </pre>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="xs"
                  variant="secondary"
                  icon={
                    copied === 'docker' ? (
                      <Check className="h-3 w-3 text-success-fg" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )
                  }
                  onClick={() => void handleCopy('docker', GHCR_DOCKER_CMD)}
                >
                  {copied === 'docker' ? '已复制命令' : '复制 Docker 命令'}
                </Button>
                <span className="text-[10px] text-fg-subtle">
                  启动后反代到 HTTPS 域名，把地址填回上方即可。
                </span>
              </div>
            </div>
          )}

          {tab === 'render' && (
            <div className="space-y-2 leading-relaxed">
              <p className="text-[10.5px] text-fg-subtle">
                不想折腾 <code className="font-mono">workers.dev</code> 域名访问或命令行，可直接一键部署到 Render（自动分配 HTTPS 域名）：
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={RENDER_DEPLOY_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11px] font-medium text-accent-fg transition-opacity hover:opacity-90"
                >
                  <ExternalLink className="h-3 w-3" />
                  一键部署到 Render
                </a>
                <span className="text-[10px] text-fg-subtle">
                  免费实例休眠后首次访问约需 30 秒唤醒
                </span>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between border-t border-line/60 pt-1.5 text-[10px] text-fg-subtle">
            <span>端到端加密：自建中转只存密文，且房主分享链接会自动带给好友</span>
            <a
              href={DEPLOY_DOCS_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 items-center gap-0.5 text-accent hover:underline"
            >
              完整文档
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
          </div>
        </div>
      )}
    </div>
  );
};
