/** Agent 工作台 · 执行层：应用变更、拍摄快照与撤销，UI 偏好经端口注入 */
import type {
  Character,
  ChatSession,
  UserPersona,
  Worldbook,
  WorldbookEntry,
} from '../../types/index.ts';
import type { PromptBlock } from '../promptPreset.ts';
import type {
  AgentAction, WorkbenchState, UiPrefsPort, ThemeValue, EnterKeyValue,
  FieldSpec, FieldChange, NavigationIntent, WorkbenchSnapshot, ApplyResult,
  CreatedEntities,
} from './types.ts';
import { isPlainObject } from './types.ts';
import {
  API_CONFIG_SPECS, MEDIA_CONFIG_SPECS, SESSION_SPECS, UI_PREF_SPECS,
} from './schema.ts';
import { ENTER_KEY_SYNC_EVENT } from '../workbenchEvents.ts';
import { uid } from '../id.ts';
import { makeRule } from '../regexRules.ts';
import { buildPresetFromTemplate, normalizePromptBlocks, BUILTIN_PRESET_TEMPLATES } from '../promptPreset.ts';

export const UI_PREF_STORAGE_KEYS = {
  theme: 'starlore.theme',
  enterKeyMode: 'starlore.enterKeyMode',
} as const;

/**
 * 事件名定义在 `workbenchEvents.ts`，这里只做转发：
 * ChatView 只需要事件名，不该为此拽进整个工作台模块。
 */

/** 浏览器实现：读写 localStorage，并同步 <html data-theme> 与回车行为事件 */
export function createBrowserUiPrefs(): UiPrefsPort {
  return {
    readTheme() {
      if (typeof document === 'undefined') return 'dark';
      return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    },
    writeTheme(value) {
      try {
        window.localStorage.setItem(UI_PREF_STORAGE_KEYS.theme, value);
      } catch {
        // 隐私模式下写不进去：本次会话内仍生效
      }
      document.documentElement.setAttribute('data-theme', value);
    },
    readEnterKeyMode() {
      try {
        return window.localStorage.getItem(UI_PREF_STORAGE_KEYS.enterKeyMode) === 'newline'
          ? 'newline'
          : 'send';
      } catch {
        return 'send';
      }
    },
    writeEnterKeyMode(value) {
      try {
        window.localStorage.setItem(UI_PREF_STORAGE_KEYS.enterKeyMode, value);
      } catch {
        // 同上
      }
      window.dispatchEvent(new CustomEvent<EnterKeyValue>(ENTER_KEY_SYNC_EVENT, { detail: value }));
    },
  };
}

/** 内存实现：单测与演示用 */
export function createMemoryUiPrefs(
  initial: { theme?: ThemeValue; enterKeyMode?: EnterKeyValue } = {}
): UiPrefsPort & { current(): { theme: ThemeValue; enterKeyMode: EnterKeyValue } } {
  let theme: ThemeValue = initial.theme ?? 'dark';
  let enterKeyMode: EnterKeyValue = initial.enterKeyMode ?? 'send';
  return {
    readTheme: () => theme,
    writeTheme: (v) => {
      theme = v;
    },
    readEnterKeyMode: () => enterKeyMode,
    writeEnterKeyMode: (v) => {
      enterKeyMode = v;
    },
    current: () => ({ theme, enterKeyMode }),
  };
}

/** 拍快照：必须在应用任何变更之前调用 */
export function captureSnapshot(state: WorkbenchState, ui: UiPrefsPort): WorkbenchSnapshot {
  return {
    apiConfig: state.apiConfig,
    mediaConfig: state.mediaConfig,
    textRules: state.textRules,
    worldbooks: state.worldbooks,
    session: state.session,
    characters: state.characters,
    personas: state.personas,
    worldbookIdKeyPresent: Object.prototype.hasOwnProperty.call(state.session, 'worldbookId'),
    ui: { theme: ui.readTheme(), enterKeyMode: ui.readEnterKeyMode() },
  };
}

function readPath(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const seg of path.split('.')) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

/** 沿路径逐层浅拷贝后写入，不改动入参 */
function writePath<T extends object>(root: T, path: string, value: unknown): T {
  const segs = path.split('.');
  const clone: Record<string, unknown> = { ...(root as Record<string, unknown>) };
  let cursor: Record<string, unknown> = clone;
  for (let i = 0; i < segs.length - 1; i += 1) {
    const seg = segs[i];
    const next = cursor[seg];
    const nextClone = isPlainObject(next) ? { ...next } : {};
    cursor[seg] = nextClone;
    cursor = nextClone;
  }
  cursor[segs[segs.length - 1]] = value;
  return clone as T;
}

/**
 * 查字段规格。
 *
 * 必须用 hasOwnProperty：`applyActions` 是导出的公共函数，UI 层直接把 Action 数组传进来，
 * 用 `specs[path]` 查表时 `__proto__` 会拿到 Object.prototype（truthy），
 * 于是 writePath 走到 `cursor['__proto__'] = value` 把对象原型换掉。
 * 正常链路已被 validateAction 挡住，这里是纵深防御。
 */
function lookupSpec(
  specs: Record<string, FieldSpec>,
  path: string
): FieldSpec | undefined {
  return Object.prototype.hasOwnProperty.call(specs, path) ? specs[path] : undefined;
}

/** 人类可读的 Action 描述，用于变更预览标题 */
export function describeAction(action: AgentAction): { label: string; detail: string } {
  switch (action.type) {
    case 'update_api_config':
      return { label: '接口与模型参数', detail: Object.keys(action.patch).join('、') };
    case 'update_media_config':
      return { label: '生图与语音', detail: Object.keys(action.patch).join('、') };
    case 'update_session_settings':
      return { label: '当前存档设置', detail: Object.keys(action.patch).join('、') };
    case 'update_ui_prefs':
      return { label: '界面偏好', detail: Object.keys(action.patch).join('、') };
    case 'create_text_rule': {
      const names = action.rules?.map((r) => r.name ?? r.find) ?? (action.rule ? [action.rule.name ?? action.rule.find] : []);
      return {
        label: names.length > 1 ? `新建 ${names.length} 条正文规则` : '新建正文规则',
        detail: names.join('、') || '（未命名）',
      };
    }
    case 'create_worldbook_entry': {
      const titles = action.entries?.map((e) => e.title) ?? (action.entry ? [action.entry.title] : []);
      return {
        label: titles.length > 1 ? `新建 ${titles.length} 条世界书词条` : '新建世界书词条',
        detail: titles.join('、') || '（未命名）',
      };
    }
    case 'create_prompt_preset':
      return {
        label: '新建提示词预设',
        detail: `${action.name ? `「${action.name}」· ` : ''}${action.blocks.length} 个提示块`,
      };
    case 'apply_prompt_template': {
      const tpl = BUILTIN_PRESET_TEMPLATES.find((t) => t.id === action.template);
      return { label: '切换预设模板', detail: tpl?.name ?? action.template };
    }
    case 'create_character':
      return {
        label: '新建角色卡',
        detail: `${action.character.name}${action.character.addToScene ? '（加入本场人物）' : ''}`,
      };
    case 'create_persona':
      return { label: '新建面具', detail: action.persona.name };
    case 'create_worldbook':
      return {
        label: '新建世界书',
        detail: `${action.worldbook.name}${action.worldbook.entries?.length ? ` · ${action.worldbook.entries.length} 条词条` : ''}`,
      };
    case 'open_settings_tab':
      return { label: '打开设置页', detail: action.tab };
    case 'toggle_view':
      return { label: '切换视图', detail: action.view };
  }
}

/**
 * 应用一份已校验的变更计划。
 * 纯函数：不改动入参 state；UI 偏好通过端口写入。
 */
export function applyActions(
  state: WorkbenchState,
  actions: AgentAction[],
  ui: UiPrefsPort
): ApplyResult {
  let next: WorkbenchState = {
    apiConfig: state.apiConfig,
    mediaConfig: state.mediaConfig,
    textRules: state.textRules,
    worldbooks: state.worldbooks,
    session: state.session,
    characters: state.characters,
    personas: state.personas,
  };
  const changes: FieldChange[] = [];
  const navigations: NavigationIntent[] = [];
  const created: CreatedEntities = { characters: [], personas: [], worldbooks: [] };

  const record = (path: string, spec: FieldSpec, from: unknown, to: unknown) => {
    changes.push({ path, label: spec.label, from, to, localOnly: spec.localOnly });
  };

  /** 写提示词预设：保留内置块由 normalizePromptBlocks 补齐，避免自定义块把核心能力挤掉 */
  const writePromptPreset = (blocks: PromptBlock[], label: string) => {
    const normalized = normalizePromptBlocks(blocks);
    const fromCustom = (next.apiConfig.promptPreset ?? []).filter((b) => b.kind === 'custom').length;
    const toCustom = normalized.filter((b) => b.kind === 'custom').length;
    next = { ...next, apiConfig: { ...next.apiConfig, promptPreset: normalized } };
    changes.push({ path: 'promptPreset', label, from: fromCustom, to: toCustom });
  };

  for (const action of actions) {
    switch (action.type) {
      case 'update_api_config': {
        for (const [path, value] of Object.entries(action.patch)) {
          const spec = lookupSpec(API_CONFIG_SPECS, path);
          if (!spec) continue;
          const from = readPath(next.apiConfig, path);
          if (from === value) continue;
          record(path, spec, from, value);
          next = { ...next, apiConfig: writePath(next.apiConfig, path, value) };
        }
        break;
      }
      case 'update_media_config': {
        for (const [path, value] of Object.entries(action.patch)) {
          const spec = lookupSpec(MEDIA_CONFIG_SPECS, path);
          if (!spec) continue;
          const from = readPath(next.mediaConfig, path);
          if (from === value) continue;
          record(path, spec, from, value);
          next = { ...next, mediaConfig: writePath(next.mediaConfig, path, value) };
        }
        break;
      }
      case 'update_session_settings': {
        for (const [path, value] of Object.entries(action.patch)) {
          const spec = lookupSpec(SESSION_SPECS, path);
          if (!spec) continue;
          const from = readPath(next.session, path);
          if (from === value) continue;
          record(path, spec, from, value);
          next = { ...next, session: writePath(next.session, path, value) };
        }
        break;
      }
      case 'update_ui_prefs': {
        for (const [path, value] of Object.entries(action.patch)) {
          const spec = lookupSpec(UI_PREF_SPECS, path);
          if (!spec) continue;
          if (path === 'theme') {
            const from = ui.readTheme();
            if (from === value) continue;
            record(path, spec, from, value);
            ui.writeTheme(value as ThemeValue);
          } else if (path === 'enterKeyMode') {
            const from = ui.readEnterKeyMode();
            if (from === value) continue;
            record(path, spec, from, value);
            ui.writeEnterKeyMode(value as EnterKeyValue);
          }
        }
        break;
      }
      case 'create_text_rule': {
        // RMW：store 只有整体替换入口，所以这里必须读全量再写全量
        const drafts = action.rules ?? (action.rule ? [action.rule] : []);
        if (drafts.length === 0) break;
        const rules = drafts.map((draft) => makeRule(draft));
        const from = next.textRules.length;
        next = { ...next, textRules: [...next.textRules, ...rules] };
        changes.push({
          path: 'textRules',
          label: drafts.length > 1 ? `正文规则（新增 ${drafts.length} 条）` : '正文规则',
          from,
          to: from + rules.length,
        });
        break;
      }
      case 'create_worldbook_entry': {
        const targetId = action.worldbookId ?? next.session.worldbookId ?? '';
        const index = next.worldbooks.findIndex((w) => w.id === targetId);
        const createdIndex = index < 0 ? created.worldbooks.findIndex((w) => w.id === targetId) : -1;
        const drafts = action.entries ?? (action.entry ? [action.entry] : []);
        if (drafts.length === 0) break;
        if (index < 0 && createdIndex < 0) {
          changes.push({
            path: 'worldbooks',
            label: '世界书',
            from: '未找到',
            to: targetId
              ? `目标世界书不存在：${targetId}`
              : '当前存档未绑定世界书，请先新建一本或指定 worldbookId',
          });
          break;
        }
        const newEntries: WorldbookEntry[] = drafts.map((draft) => ({
          id: uid('wbe'),
          title: draft.title,
          keywords: draft.keywords ?? [],
          alwaysActive: draft.alwaysActive ?? false,
          content: draft.content,
          enabled: draft.enabled ?? true,
        }));
        if (createdIndex >= 0) {
          const target = created.worldbooks[createdIndex];
          created.worldbooks[createdIndex] = {
            ...target,
            entries: [...target.entries, ...newEntries],
          };
          changes.push({
            path: `worldbooks[${target.name}].entries`,
            label:
              newEntries.length > 1
                ? `世界书词条（新增 ${newEntries.length} 条）`
                : `世界书词条「${newEntries[0].title}」`,
            from: target.entries.length,
            to: target.entries.length + newEntries.length,
          });
          break;
        }
        const worldbooks = next.worldbooks.slice();
        const target = worldbooks[index];
        worldbooks[index] = { ...target, entries: [...target.entries, ...newEntries] };
        next = { ...next, worldbooks };
        changes.push({
          path: `worldbooks[${target.name}].entries`,
          label: drafts.length > 1 ? `世界书词条（新增 ${drafts.length} 条）` : '世界书词条',
          from: target.entries.length,
          to: target.entries.length + newEntries.length,
        });
        break;
      }
      case 'create_prompt_preset': {
        const base =
          action.base === undefined || action.base === 'current'
            ? next.apiConfig.promptPreset ?? []
            : buildPresetFromTemplate(action.base);
        const custom: PromptBlock[] = action.blocks.map((b) => ({
          id: uid('blk'),
          name: b.name,
          kind: 'custom',
          role: b.role,
          enabled: b.enabled !== false,
          content: b.content,
          ...(b.position === 'at_depth' ? { position: 'at_depth' as const, depth: b.depth ?? 4 } : {}),
        }));
        writePromptPreset(
          [...base, ...custom],
          action.name ? `提示词预设「${action.name}」` : '提示词预设'
        );
        break;
      }
      case 'apply_prompt_template': {
        writePromptPreset(buildPresetFromTemplate(action.template), '提示词预设模板');
        break;
      }
      case 'create_character': {
        const c = action.character;
        const char: Character = {
          id: uid('char'),
          name: c.name,
          avatar: c.avatar || '🎭',
          tagline: c.tagline ?? '',
          personality: c.personality,
          scenario: c.scenario ?? '',
          speakingStyle: c.speakingStyle ?? '',
          firstMessage: c.firstMessage ?? '',
          exampleDialogue: c.exampleDialogue ?? '',
          ...(c.appearance ? { appearance: c.appearance } : {}),
          ...(c.worldbookId ? { worldbookId: c.worldbookId } : {}),
          createdAt: Date.now(),
          origin: 'manual',
        };
        created.characters.push(char);
        changes.push({
          path: `characters[${char.name}]`,
          label: char.name,
          from: '（新建）',
          to: char.tagline || '角色卡',
        });
        // 加入在场人物：主角位置不动，只往配角名单里加，且去重
        if (c.addToScene !== false && next.session.characterId !== char.id) {
          const castIds = next.session.castIds ?? [];
          if (!castIds.includes(char.id)) {
            next = { ...next, session: { ...next.session, castIds: [...castIds, char.id] } };
          }
        }
        break;
      }
      case 'create_persona': {
        const p = action.persona;
        const persona: UserPersona = {
          id: uid('persona'),
          name: p.name,
          avatar: p.avatar || '🙂',
          description: p.description,
        };
        created.personas.push(persona);
        changes.push({
          path: `personas[${persona.name}]`,
          label: persona.name,
          from: '（新建）',
          to: '面具',
        });
        break;
      }
      case 'create_worldbook': {
        const wb = action.worldbook;
        const entries: WorldbookEntry[] = (wb.entries ?? []).map((e) => ({
          id: uid('wbe'),
          title: e.title,
          keywords: e.keywords ?? [],
          alwaysActive: e.alwaysActive ?? false,
          content: e.content,
          enabled: e.enabled ?? true,
        }));
        const worldbook: Worldbook = {
          id: uid('wb'),
          name: wb.name,
          description: wb.description ?? '',
          globalLore: wb.globalLore ?? '',
          entries,
        };
        created.worldbooks.push(worldbook);
        changes.push({
          path: `worldbooks[${worldbook.name}]`,
          label: worldbook.name,
          from: '（新建）',
          to: entries.length > 0 ? `${entries.length} 条词条` : '空世界书',
        });
        if (action.bindToSession !== false) {
          const prevWbId = next.session.worldbookId;
          next = { ...next, session: { ...next.session, worldbookId: worldbook.id } };
          changes.push({
            path: 'session.worldbookId',
            label: '当前存档绑定世界书',
            from: prevWbId ?? '（未绑定）',
            to: worldbook.name,
          });
        }
        break;
      }
      case 'open_settings_tab':
        navigations.push({ kind: 'settings_tab', target: action.tab });
        break;
      case 'toggle_view':
        navigations.push({ kind: 'view', target: action.view });
        break;
    }
  }

  return { state: next, changes, navigations, created };
}

/**
 * 回滚到快照。
 * worldbookId 按「键是否存在」原样还原：缺失就删键，保留继承语义。
 */
export function revertSnapshot(snapshot: WorkbenchSnapshot, ui: UiPrefsPort): WorkbenchState {
  const session: ChatSession = { ...snapshot.session };
  if (snapshot.worldbookIdKeyPresent) {
    session.worldbookId = snapshot.session.worldbookId;
  } else {
    delete session.worldbookId;
  }

  ui.writeTheme(snapshot.ui.theme);
  ui.writeEnterKeyMode(snapshot.ui.enterKeyMode);

  return {
    apiConfig: snapshot.apiConfig,
    mediaConfig: snapshot.mediaConfig,
    textRules: snapshot.textRules,
    worldbooks: snapshot.worldbooks,
    session,
    characters: snapshot.characters,
    personas: snapshot.personas,
  };
}
