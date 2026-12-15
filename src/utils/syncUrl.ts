/**
 * 同步链接中的密钥只能放在 URL fragment 中：fragment 不会随首次页面请求发送到服务器，
 * 也不会进入常规服务端访问日志。query 读取仅用于兼容升级前已经生成的链接。
 */
import { parseRoomInvitation } from './roomCode.ts';
/**
 * 从同步链接（#sync=SL-...&relay=https://... 或旧版 ?sync=...）中提取同步码与可选自定义中转。
 */
export function extractSyncInviteFromUrl(
  rawUrl: string
): { code: string; relayUrl?: string } | null {
  try {
    const url = new URL(rawUrl);
    const fragmentParams = new URLSearchParams(url.hash.replace(/^#/, ''));
    const code = (fragmentParams.get('sync') || url.searchParams.get('sync') || '').trim();
    if (!code) return null;
    const rawRelay = (fragmentParams.get('relay') || url.searchParams.get('relay') || '').trim();
    const relayUrl =
      rawRelay && /^https?:\/\//i.test(rawRelay) && !isTauriOrigin(rawRelay)
        ? rawRelay.replace(/\/+$/, '')
        : undefined;
    return relayUrl ? { code, relayUrl } : { code };
  } catch {
    return null;
  }
}

export function extractSyncCodeFromUrl(rawUrl: string): string | null {
  return extractSyncInviteFromUrl(rawUrl)?.code ?? null;
}

export function buildSyncShareUrl(
  origin: string,
  pathname: string,
  code: string,
  relayUrl?: string
): string {
  const trimmedRelay = relayUrl?.trim().replace(/\/+$/, '');
  const base = `${origin}${pathname}#sync=${encodeURIComponent(code)}`;
  if (trimmedRelay && /^https?:\/\//i.test(trimmedRelay) && !isTauriOrigin(trimmedRelay)) {
    return `${base}&relay=${encodeURIComponent(trimmedRelay)}`;
  }
  return base;
}

/**
 * 生成联机房间一键邀请链接：密钥与可选自定义中转放在 URL fragment 中，
 * 不会随首次页面请求发送到服务器日志。
 */
export function buildRoomShareUrl(
  origin: string,
  pathname: string,
  code: string,
  relayUrl?: string
): string {
  const params = new URLSearchParams();
  params.set('room', code.trim());
  const trimmedRelay = relayUrl?.trim().replace(/\/+$/, '');
  if (trimmedRelay) params.set('relay', trimmedRelay);
  return `${origin}${pathname}#${params.toString()}`;
}

export function isTauriOrigin(origin: string): boolean {
  return /^(https?:\/\/tauri\.localhost|tauri:\/\/|file:\/\/)/i.test(origin.trim());
}

/**
 * 生成跨端房间口令（Desktop / Android APP 无网页域名时使用）：
 * `RM-<roomId>.<key>@https://...`；Web 端与 APP 端输入框均可直接粘贴解析。
 */
export function buildRoomCrossAppToken(code: string, relayUrl?: string): string {
  const cleanCode = code.trim();
  const cleanRelay = relayUrl?.trim().replace(/\/+$/, '');
  if (cleanRelay && /^https?:\/\//i.test(cleanRelay) && !isTauriOrigin(cleanRelay)) {
    return `${cleanCode}@${cleanRelay}`;
  }
  return cleanCode;
}

/**
 * 从完整邀请链接（#room=...&relay=...）或跨端口令（RM-...@https://...）中
 * 提取房间邀请码与可选中转地址。
 */
export function extractRoomInviteFromUrl(
  rawInput: string
): { code: string; relayUrl?: string } | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('RM-')) {
    // 裸码（RM-<roomId>.<key>，不带中转）与配对码 SLP- 对齐：直接返回 code，
    // 由调用方决定用默认中转还是提示用户补填。
    const atIdx = trimmed.indexOf('@');
    if (atIdx < 0) {
      // 粘贴时常带上说明文字 / 换行：取第一段，并校验邀请码格式本身是否合法
      const candidate = trimmed.split(/\s+/)[0].trim();
      return parseRoomInvitation(candidate) ? { code: candidate } : null;
    }
    if (atIdx === 0) return null;
    const code = trimmed.slice(0, atIdx).trim();
    if (!parseRoomInvitation(code)) return null;
    const rawRelay = trimmed.slice(atIdx + 1).trim();
    const relayUrl =
      rawRelay && /^https?:\/\//i.test(rawRelay) && !isTauriOrigin(rawRelay)
        ? rawRelay.replace(/\/+$/, '')
        : undefined;
    return relayUrl ? { code, relayUrl } : { code };
  }
  try {
    const url = new URL(trimmed);
    const fragmentParams = new URLSearchParams(url.hash.replace(/^#/, ''));
    const code = (fragmentParams.get('room') || url.searchParams.get('room') || '').trim();
    if (!code.startsWith('RM-')) return null;
    const rawRelay = (fragmentParams.get('relay') || url.searchParams.get('relay') || '').trim();
    const relayUrl =
      rawRelay && /^https?:\/\//i.test(rawRelay) && !isTauriOrigin(rawRelay)
        ? rawRelay.replace(/\/+$/, '')
        : undefined;
    return { code, relayUrl };
  } catch {
    return null;
  }
}

export function buildPairShareUrl(
  origin: string,
  pathname: string,
  code: string,
  relayUrl?: string
): string {
  const params = new URLSearchParams();
  params.set('pair', code.trim());
  const trimmedRelay = relayUrl?.trim().replace(/\/+$/, '');
  if (trimmedRelay && !isTauriOrigin(trimmedRelay)) params.set('relay', trimmedRelay);
  return `${origin}${pathname}#${params.toString()}`;
}

export function extractPairInviteFromUrl(
  rawInput: string
): { code: string; relayUrl?: string } | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('SLP-')) {
    const atIdx = trimmed.indexOf('@');
    if (atIdx <= 0) return { code: trimmed };
    const code = trimmed.slice(0, atIdx).trim();
    const rawRelay = trimmed.slice(atIdx + 1).trim();
    const relayUrl =
      rawRelay && /^https?:\/\//i.test(rawRelay) && !isTauriOrigin(rawRelay)
        ? rawRelay.replace(/\/+$/, '')
        : undefined;
    return relayUrl ? { code, relayUrl } : { code };
  }
  try {
    const url = new URL(trimmed);
    const fragmentParams = new URLSearchParams(url.hash.replace(/^#/, ''));
    const code = (fragmentParams.get('pair') || url.searchParams.get('pair') || '').trim();
    if (!code.startsWith('SLP-')) return null;
    const rawRelay = (fragmentParams.get('relay') || url.searchParams.get('relay') || '').trim();
    const relayUrl =
      rawRelay && /^https?:\/\//i.test(rawRelay) && !isTauriOrigin(rawRelay)
        ? rawRelay.replace(/\/+$/, '')
        : undefined;
    return { code, relayUrl };
  } catch {
    return null;
  }
}
