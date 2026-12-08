import React from 'react';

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

    return (
      <div className="flex min-h-dvh items-center justify-center bg-app p-6 text-fg">
        <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 shadow-pop">
          <h2 className="text-base font-semibold">页面渲染遇到了意外错误</h2>
          <p className="mt-2 text-xs leading-relaxed text-fg-muted">
            你的存档数据仍在本地安全保存，不会因为本次界面异常而丢失。
          </p>
          <pre className="mt-3 max-h-32 overflow-auto rounded-xl border border-line bg-app/60 p-3 text-[11px] text-fg-muted">
            {this.state.error.message || String(this.state.error)}
          </pre>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={this.handleReset}
              className="rounded-xl bg-accent px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-90"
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
