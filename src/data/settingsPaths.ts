/**
 * 全站真实的设置路径文案常量，供报错提示、AI 管家手册与指引统一引用，避免文案漂移。
 */
export const SETTINGS_PATHS = {
  characters: '设置 → 角色与世界 → 登场角色',
  personas: '设置 → 角色与世界 → 我的面具',
  worldbooks: '设置 → 角色与世界 → 世界书',
  plot: '设置 → 剧场与规则 → 剧情玩法',
  memory: '设置 → 剧场与规则 → 剧情记忆',
  preset: '设置 → 剧场与规则 → 预设编排',
  api: '设置 → 模型与媒体 → 接口与模型',
  apiConnection: '设置 → 模型与媒体 → 接口与模型 → 接口连接',
  apiGeneration: '设置 → 模型与媒体 → 接口与模型 → 常用生成与上下文预算',
  apiSidecar: '设置 → 模型与媒体 → 接口与模型 → 旁路小模型',
  media: '设置 → 模型与媒体 → 生图与语音',
  text: '设置 → 外观与系统 → 界面与正文',
  readingPrefs: '设置 → 外观与系统 → 界面与正文 → 正文阅读',
  actionBar: '设置 → 外观与系统 → 界面与正文 → 消息操作条',
  uiSkins: '设置 → 外观与系统 → 界面与正文 → UI 皮肤',
  extensions: '设置 → 外观与系统 → 扩展面板',
  sync: '设置 → 外观与系统 → 同步与关于',
  enterKey: '设置 → 外观与系统 → 同步与关于 → 输入与快捷键',
} as const;
