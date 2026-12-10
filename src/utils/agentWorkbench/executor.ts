/** Agent 工作台 · 执行层：应用变更、拍摄快照与撤销，UI 偏好经端口注入 */
import type { ChatSession, WorldbookEntry } from '../../types/index.ts';
import type {
  AgentAction, WorkbenchState, UiPrefsPort, ThemeValue, EnterKeyValue,
  FieldSpec, FieldChange, NavigationIntent, WorkbenchSnapshot, ApplyResult,
} from './types.ts';
import { isPlainObject } from './types.ts';
import {
  API_CONFIG_SPECS, MEDIA_CONFIG_SPECS, SESSION_SPECS, UI_PREF_SPECS,
} from './schema.ts';
import { ENTER_KEY_SYNC_EVENT } from '../workbenchEvents.ts';
import { uid } from '../id.ts';
import { makeRule } from '../regexRules.ts';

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
    case 'create_text_rule':
      return { label: '新建正文规则', detail: action.rule.name ?? action.rule.find };
    case 'create_worldbook_entry':
      return { label: '新建世界书词条', detail: action.entry.title };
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
  };
  const changes: FieldChange[] = [];
  const navigations: NavigationIntent[] = [];

  const record = (path: string, spec: FieldSpec, from: unknown, to: unknown) => {
    changes.push({ path, label: spec.label, from, to, localOnly: spec.localOnly });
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
        const rule = makeRule(action.rule);
        next = { ...next, textRules: [...next.textRules, rule] };
        changes.push({
          path: 'textRules',
          label: '正文规则',
          from: next.textRules.length - 1,
          to: next.textRules.length,
        });
        break;
      }
      case 'create_worldbook_entry': {
        const targetId = action.worldbookId ?? next.session.worldbookId ?? '';
        const index = next.worldbooks.findIndex((w) => w.id === targetId);
        if (index < 0) {
          changes.push({
            path: 'worldbooks',
            label: '世界书',
            from: '未找到',
            to: `目标世界书不存在：${targetId || '(未绑定)'}`,
          });
          break;
        }
        const entry: WorldbookEntry = {
          id: uid('wbe'),
          title: action.entry.title,
          keywords: action.entry.keywords ?? [],
          alwaysActive: action.entry.alwaysActive ?? false,
          content: action.entry.content,
          enabled: action.entry.enabled ?? true,
        };
        const worldbooks = next.worldbooks.slice();
        const target = worldbooks[index];
        worldbooks[index] = { ...target, entries: [...target.entries, entry] };
        next = { ...next, worldbooks };
        changes.push({
          path: `worldbooks[${target.name}].entries`,
          label: '世界书词条',
          from: target.entries.length,
          to: target.entries.length + 1,
        });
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

  return { state: next, changes, navigations };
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
  };
}
