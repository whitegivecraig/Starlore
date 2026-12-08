/** 极简类名拼接：忽略 undefined / false，避免为一个 clsx 引入依赖 */
export const cn = (...parts: (string | false | null | undefined)[]): string =>
  parts.filter(Boolean).join(' ');
