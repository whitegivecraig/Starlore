/**
 * 余额展示用的两个纯格式化函数。
 *
 * 单独成文件的原因：聊天顶栏只用到这两个小函数，却会把整个 `balanceClient`
 * （含各厂商的余额查询与错误归一化）拽进首屏主包。拆出来后主包只留几百字节。
 */

export function currencySymbol(currency?: string): string {
  if (!currency) return '';
  const c = currency.toUpperCase();
  if (c === 'CNY' || c === 'RMB') return '¥';
  if (c === 'USD') return '$';
  return `${currency} `;
}

export function formatBalanceTime(ts: number): string {
  const d = new Date(ts);
  const now = Date.now();
  const diff = now - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  return d.toLocaleString([], {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
