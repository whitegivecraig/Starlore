import React from 'react';
import { isChunkLoadError } from '../utils/lazyRetry.ts';

interface ErrorBoundaryState {
  error: Error | null;
}

interface AppErrorBoundaryProps {
  children: React.ReactNode;
}

/**
 * 全局错误边界：防止单次渲染异常导致整个应用白屏，并提供重试与本地存档抢救导出。
 */
export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[AppErrorBoundary]', error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ error: null });
  };

  private handleExportLocal = () => {
    try {
      const raw = localStorage.getItem('starlore_rp_state_v1');
      if (!raw) return;
      const blob = new Blob([raw], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `starlore-rescue-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      /* ignore */
    }
  };

  render() {
    if (!this.state.error) return this.props.children;
    const hasLocal =
      typeof localStorage !== 'undefined' && !!localStorage.getItem('starlore_rp_state_v1');
    const isChunkErr = isChunkLoadError(this.state.error);

    return (
      <div className="flex min-h-dvh items-center justify-center bg-app p-6 text-fg">
        <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 shadow-pop">
          <h2 className="text-base font-semibold">
            {isChunkErr ? '页面资源已更新或网络中断' : '页面渲染遇到了意外错误'}
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-fg-muted">
            {isChunkErr
              ? '检测到新版本发布或动态模块加载失败，刷新页面即可恢复最新界面；你的本地存档不会丢失。'
              : '你的存档数据仍在本地安全保存，不会因为本次界面异常而丢失。'}
          </p>
          <pre className="mt-3 max-h-32 overflow-auto rounded-xl border border-line bg-app/60 p-3 text-[11px] text-fg-muted">
            {this.state.error.message || String(this.state.error)}
          </pre>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-xl bg-accent-solid px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-90 cursor-pointer"
            >
              刷新页面
            </button>
            <button
              type="button"
              onClick={this.handleReset}
              className="rounded-xl border border-line px-3.5 py-1.5 text-xs text-fg hover:bg-raised cursor-pointer"
            >
              重试渲染
            </button>
            {hasLocal && (
              <button
                type="button"
                onClick={this.handleExportLocal}
                className="rounded-xl border border-line px-3.5 py-1.5 text-xs text-fg hover:bg-raised"
              >
                导出本地快照
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}

interface InlineErrorBoundaryProps {
  children: React.ReactNode;
  fallbackText?: string;
}

/**
 * 局部错误边界：用于包裹单条消息或沙盒卡片，防止单条内容异常拖垮整场对话。
 */
export class InlineErrorBoundary extends React.Component<
  InlineErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error): void {
    console.warn('[InlineErrorBoundary]', error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="rounded-xl border border-line/80 bg-surface/60 px-3 py-2 text-xs text-fg-muted">
        {this.props.fallbackText || '该内容片段渲染失败，已自动隔离。'}
      </div>
    );
  }
}

interface PanelErrorBoundaryProps {
  children: React.ReactNode;
  title?: string;
}

/**
 * 面板级错误边界：包裹懒加载面板或弹窗（配合 key 切换自动重置），
 * 并针对动态模块加载失败（如发版后旧页面请求失效的 hash chunk）提供一键刷新恢复。
 */
export class PanelErrorBoundary extends React.Component<
  PanelErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[PanelErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    const isChunkErr = isChunkLoadError(this.state.error);
    return (
      <div className="rounded-xl border border-danger-line bg-danger-soft/40 p-4 text-xs text-fg space-y-2.5">
        <div className="font-semibold text-danger-fg">
          {isChunkErr
            ? '模块资源已更新或加载超时'
            : this.props.title || '该面板渲染时遇到异常'}
        </div>
        <p className="text-[11px] leading-relaxed text-fg-muted">
          {isChunkErr
            ? '当前页面缓存的资源版本与服务器不一致，刷新页面即可恢复最新模块（本地存档不受影响）。'
            : this.state.error.message || '请重试或切换其他面板。'}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg bg-accent-solid px-3 py-1 text-[11px] font-medium text-white hover:opacity-90 cursor-pointer"
          >
            刷新页面
          </button>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="rounded-lg border border-line bg-surface px-3 py-1 text-[11px] text-fg hover:bg-hover cursor-pointer"
          >
            重试加载
          </button>
        </div>
      </div>
    );
  }
}
