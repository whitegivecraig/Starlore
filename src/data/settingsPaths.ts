/**
 * 全站真实的设置路径文案常量，供报错提示、AI 管家手册与指引统一引用，避免文案漂移。
 */
export const SETTINGS_PATHS = {
  characters: '设置 → 角色与面具 → 登场角色',
  personas: '设置 → 角色与面具 → 我的面具',
  worldbooks: '设置 → 剧本与世界 → 世界书',
  plot: '设置 → 剧本与世界 → 剧情玩法',
  memory: '设置 → 剧本与世界 → 剧情记忆',
  api: '设置 → 模型与引擎 → 接口与模型',
  apiConnection: '设置 → 模型与引擎 → 接口与模型 → 接口连接',
  apiGeneration: '设置 → 模型与引擎 → 接口与模型 → 常用生成与上下文预算',
  apiSidecar: '设置 → 模型与引擎 → 接口与模型 → 旁路小模型',
  media: '设置 → 模型与引擎 → 生图与语音',
  preset: '设置 → 模型与引擎 → 预设编排',
  text: '设置 → 模型与引擎 → 界面与正文',
  readingPrefs: '设置 → 模型与引擎 → 界面与正文 → 正文阅读',
  actionBar: '设置 → 模型与引擎 → 界面与正文 → 消息操作条',
  uiSkins: '设置 → 模型与引擎 → 界面与正文 → UI 皮肤',
  extensions: '设置 → 模型与引擎 → 扩展面板',
  sync: '设置 → 同步与关于',
  enterKey: '设置 → 同步与关于 → 回车键行为',
} as const;
