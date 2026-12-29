import type { CardRefineMeta, Character, VoiceProfile, Worldbook } from '../../types/index.ts';
import { markManualEdit } from '../../utils/cardRefineState.ts';
import type { ImportedCharacter } from '../../utils/cardImport.ts';
import { uid } from '../../utils/id.ts';
import { isSameNpcName, npcToCharacter, type ParsedNpc } from '../../utils/npcCast.ts';
import { uniqueImportedName } from '../stateNormalizer.ts';
import type { PersistedState } from '../useAppStore.ts';

export function upsertCharacterInState(
  prev: PersistedState,
  char: Character,
  opts?: { markManualEdit?: boolean; refineMeta?: CardRefineMeta }
): PersistedState {
  const exists = prev.characters.some((c) => c.id === char.id);
  let next = char;
  if (opts?.markManualEdit) {
    const session = prev.sessions.find((s) => s.id === prev.activeSessionId);
    next = { ...next, cardRefine: markManualEdit(session, char) };
  } else if (opts?.refineMeta) {
    next = { ...next, cardRefine: opts.refineMeta };
  }
  return {
    ...prev,
    characters: exists
      ? prev.characters.map((c) => (c.id === char.id ? next : c))
      : [next, ...prev.characters],
  };
}

export function setCharacterVoiceProfileInState(
  prev: PersistedState,
  charId: string,
  profile: VoiceProfile
): PersistedState {
  return {
    ...prev,
    characters: prev.characters.map((c) =>
      c.id === charId ? { ...c, voiceProfile: profile } : c
    ),
  };
}

export function deleteCharacterInState(prev: PersistedState, charId: string): PersistedState {
  if (prev.characters.length <= 1) return prev;
  return {
    ...prev,
    characters: prev.characters.filter((c) => c.id !== charId),
    sessions: prev.sessions.map((s) =>
      s.castIds?.includes(charId)
        ? { ...s, castIds: s.castIds.filter((id) => id !== charId) }
        : s
    ),
  };
}

export function registerStoryCharactersInState(
  prev: PersistedState,
  sessionId: string,
  npcs: ParsedNpc[],
  context?: string
): { state: PersistedState; result: Character[] } {
  const session = prev.sessions.find((s) => s.id === sessionId);
  if (!session || npcs.length === 0) return { state: prev, result: [] };

  const persona = prev.personas.find((p) => p.id === session.personaId);
  const mainChar = prev.characters.find((c) => c.id === session.characterId);
  const knownNameList: string[] = [];
  for (const c of prev.characters) if (c.name.trim()) knownNameList.push(c.name.trim());
  for (const p of prev.personas) if (p?.name?.trim()) knownNameList.push(p.name.trim());
  if (persona?.name?.trim()) knownNameList.push(persona.name.trim());
  if (mainChar?.name?.trim()) knownNameList.push(mainChar.name.trim());

  const linkedIds: string[] = [];
  const created: Character[] = [];

  for (const npc of npcs) {
    const name = npc.name.trim();
    if (!name) continue;
    const hit = prev.characters.find((c) => isSameNpcName(c.name, name));
    if (hit) {
      if (hit.id !== session.characterId) linkedIds.push(hit.id);
      continue;
    }
    if (knownNameList.some((known) => isSameNpcName(known, name))) continue;
    knownNameList.push(name);
    created.push(
      npcToCharacter(npc, {
        sessionId,
        sessionTitle: session.title,
        context,
        worldbookId: session.worldbookId ?? mainChar?.worldbookId,
      })
    );
  }
  if (created.length === 0 && linkedIds.length === 0) {
    return { state: prev, result: [] };
  }

  const addIds = [...linkedIds, ...created.map((c) => c.id)];
  return {
    state: {
      ...prev,
      characters: created.length > 0 ? [...created, ...prev.characters] : prev.characters,
      sessions: prev.sessions.map((s) =>
        s.id === sessionId
          ? {
              ...s,
              castIds: Array.from(new Set([...(s.castIds ?? []), ...addIds])),
              updatedAt: Date.now(),
            }
          : s
      ),
    },
    result: created,
  };
}

export function importCharactersInState(
  prev: PersistedState,
  chars: ImportedCharacter[]
): {
  state: PersistedState;
  result: { added: number; renamed: number; worldbooks: number };
} {
  const used = new Set(prev.characters.map((c) => c.name.trim()));
  const usedBooks = new Set(prev.worldbooks.map((w) => w.name.trim()));
  let renamed = 0;
  const newBooks: Worldbook[] = [];

  const imported = chars.map((char) => {
    const picked = uniqueImportedName(char.name, used);
    if (picked.renamed) renamed += 1;
    let worldbookId: string | undefined;
    if (char.attachWorldbook) {
      const book = char.attachWorldbook;
      const bookName = uniqueImportedName(book.name, usedBooks);
      const created: Worldbook = {
        ...book,
        id: uid('wb'),
        name: bookName.name,
        entries: book.entries.map((entry) => ({ ...entry, id: uid('wbe') })),
      };
      newBooks.push(created);
      worldbookId = created.id;
    }
    const { attachWorldbook: _attached, importedTextRules: _rules, ...rest } = char;
    return { ...rest, id: uid('char'), name: picked.name, worldbookId };
  });

  return {
    state: {
      ...prev,
      characters: [...imported, ...prev.characters],
      worldbooks: [...newBooks, ...prev.worldbooks],
    },
    result: { added: imported.length, renamed, worldbooks: newBooks.length },
  };
}
