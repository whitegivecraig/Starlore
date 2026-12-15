/**
 * 本地推理地址判定（零依赖小模块）：单独成文件，
 * 让只需判断「是否本地模型」的首屏代码不必把整套上下文诊断打进主包。
 */
export function isLocalInferenceUrl(baseUrl?: string): boolean {
  const raw = (baseUrl || '').trim().toLowerCase();
  if (!raw) return false;
  return (
    raw.includes('127.0.0.1') ||
    raw.includes('localhost') ||
    raw.includes('0.0.0.0') ||
    /^https?:\/\/(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(raw)
  );
}
