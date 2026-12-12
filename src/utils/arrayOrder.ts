/**
 * 列表顺序调整：拖拽排序共用。
 * 纯函数，不改原数组；越界 / 同源目标时返回副本原序，避免调用方额外防御。
 */

export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= list.length ||
    to >= list.length
  ) {
    return [...list];
  }
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** 按 id 把 fromId 移动到 toId 所在的位置（toId 是被插入到的目标下标） */
export function moveById<T>(
  list: readonly T[],
  getId: (item: T) => string,
  fromId: string,
  toId: string
): T[] {
  const from = list.findIndex((item) => getId(item) === fromId);
  const to = list.findIndex((item) => getId(item) === toId);
  return moveItem(list, from, to);
}

/**
 * 把「显式顺序 + 剩余项」拼成完整顺序：order 里缺失 / 多余的条目会被剔除或补到末尾。
 * 用于 worldState.flagOrder / inventoryOrder 这类「用户拖出来的顺序」字段。
 */
export function orderedKeys<T>(
  keys: readonly T[],
  order: readonly T[] | undefined
): T[] {
  if (!order || order.length === 0) return [...keys];
  const seen = new Set<T>();
  const head: T[] = [];
  for (const key of order) {
    if (seen.has(key)) continue;
    seen.add(key);
    head.push(key);
  }
  const tail = keys.filter((key) => !seen.has(key));
  // order 里已经不存在的旧键直接丢掉，避免顺序表越积越长
  return [...head.filter((key) => keys.includes(key)), ...tail];
}
