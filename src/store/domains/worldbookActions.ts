import type { Worldbook } from '../../types/index.ts';
import { uid } from '../../utils/id.ts';
import type { ParsedPlace } from '../../utils/npcCast.ts';
import { uniqueImportedName } from '../stateNormalizer.ts';
import type { PersistedState } from '../useAppStore.ts';

export function upsertWorldbookInState(prev: PersistedState, wb: Worldbook): PersistedState {
  const exists = prev.worldbooks.some((w) => w.id === wb.id);
  return {
    ...prev,
    worldbooks: exists
      ? prev.worldbooks.map((w) => (w.id === wb.id ? wb : w))
      : [wb, ...prev.worldbooks],
  };
}

export function deleteWorldbookInState(prev: PersistedState, wbId: string): PersistedState {
  return {
    ...prev,
    worldbooks: prev.worldbooks.filter((w) => w.id !== wbId),
  };
}

export function importWorldbooksInState(
  prev: PersistedState,
  books: Worldbook[]
): { state: PersistedState; result: { added: number; renamed: number } } {
  const used = new Set(prev.worldbooks.map((w) => w.name.trim()));
  let renamed = 0;
  const imported = books.map((book) => {
    const picked = uniqueImportedName(book.name, used);
    if (picked.renamed) renamed += 1;
    return {
      ...book,
      id: uid('wb'),
      name: picked.name,
      entries: book.entries.map((entry) => ({ ...entry, id: uid('wbe') })),
    };
  });
  return {
    state: { ...prev, worldbooks: [...imported, ...prev.worldbooks] },
    result: { added: imported.length, renamed },
  };
}

export function registerWorldbookPlacesInState(
  prev: PersistedState,
  sessionId: string,
  places: ParsedPlace[],
  context?: string
): { state: PersistedState; result: ParsedPlace[] } {
  if (!places.length) return { state: prev, result: [] };
  const session = prev.sessions.find((s) => s.id === sessionId);
  const character = prev.characters.find((c) => c.id === session?.characterId);
  const snippet = (context || '').replace(/\s+/g, ' ').trim().slice(-120);

  const targetId = session?.worldbookId ?? character?.worldbookId;
  const target = prev.worldbooks.find((w) => w.id === targetId) ?? prev.worldbooks[0];

  const added: ParsedPlace[] = [];
  const entries = target ? [...target.entries] : [];
  const byTitle = new Map(entries.map((e, idx) => [e.title.trim(), idx]));
  let updatedExisting = false;

  for (const place of places) {
    const name = place.name.trim();
    if (!name) continue;
    const rawDetail = [place.description, place.vibe].filter(Boolean).join('；');
    const detail =
      place.category && place.category !== '地点' && rawDetail
        ? `[${place.category}] ${rawDetail}`
        : rawDetail;
    const existingIdx = byTitle.get(name);
    if (existingIdx !== undefined) {
      // 同名地点再次出现新线索/氛围变化时，增量补充到原条目中，避免丢失新动态
      const prevEntry = entries[existingIdx];
      if (detail && !prevEntry.content.includes(detail)) {
        entries[existingIdx] = {
          ...prevEntry,
          content: `${prevEntry.content}\n最新动态：${detail}`.slice(0, 1200),
        };
        updatedExisting = true;
        added.push(place);
      }
      continue;
    }

    byTitle.set(name, entries.length);
    const content = [
      detail || '剧情中出现的地点。',
      snippet ? `登场片段：……${snippet}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    entries.push({
      id: uid('loc'),
      title: name,
      keywords: [name],
      alwaysActive: false,
      content,
      enabled: true,
    });
    added.push(place);
  }
  if (added.length === 0 && !updatedExisting) return { state: prev, result: [] };

  const createdBook = !target;
  const nextBook: Worldbook = target
    ? { ...target, entries }
    : {
        id: uid('wb'),
        name: '剧情地点',
        description: '剧情推进中自动登记的地点与场景',
        globalLore: '',
        entries,
      };
  let nextState = upsertWorldbookInState(prev, nextBook);
  // 若当前存档原本未绑定世界书，新建「剧情地点」后自动绑定到当前存档，确保下一轮立即可触发
  if (createdBook && session) {
    nextState = {
      ...nextState,
      sessions: nextState.sessions.map((s) =>
        s.id === sessionId ? { ...s, worldbookId: nextBook.id, updatedAt: Date.now() } : s
      ),
    };
  }
  return {
    state: nextState,
    result: added,
  };
}
