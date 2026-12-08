/**
 * 复制文本。
 *
 * `navigator.clipboard` 只在安全上下文（https / localhost）里存在，
 * 线上是用 `http://IP/rp/` 访问的，此时它是 undefined，直接调会抛错、
 * 表现就是「点了没反应」。所以这里留一条 execCommand 的老路兜底，
 * 并把「到底成没成」返回给调用方，让界面能给出反馈。
 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;

  if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 权限被拒或接口异常，继续走兜底
    }
  }

  return legacyCopy(text);
}

/** http 环境下的兜底：临时 textarea + execCommand('copy') */
function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined') return false;

  const active = document.activeElement as HTMLElement | null;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '-9999px';
  area.style.opacity = '0';

  document.body.appendChild(area);
  let ok = false;
  try {
    area.select();
    area.setSelectionRange(0, area.value.length);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(area);
    active?.focus?.();
  }
  return ok;
}
