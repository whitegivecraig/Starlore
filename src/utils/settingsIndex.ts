export type SettingTabId =
  | 'characters'
  | 'worldbooks'
  | 'personas'
  | 'plot'
  | 'memory'
  | 'preset'
  | 'text'
  | 'api'
  | 'media'
  | 'extensions'
  | 'sync';

export interface SettingSearchItem {
  id: string;
  label: string;
  path: string;
  tab: SettingTabId;
  anchor?: string;
  keywords: string;
}

/**
 * 设置项搜索索引（覆盖 11 个子面板的高频项）。
 * 注意：每个 anchor 必须在源码 data-setting-anchor="..." 中真实存在，
 * 由 tests/settingsIndex.test.ts 做静态一致性校验。
 */
export const SETTINGS_SEARCH_INDEX: readonly SettingSearchItem[] = [
  // 角色与世界 → 登场角色
  { id: 'import-char', label: '导入酒馆角色卡（PNG / JSON）', path: '登场角色', tab: 'characters', anchor: 'char-toolbar', keywords: '导入 角色卡 png json sillytavern chub tavern v2 v3' },
  { id: 'ai-char', label: 'AI 一句话生成角色卡', path: '登场角色', tab: 'characters', anchor: 'char-toolbar', keywords: 'ai 生成 建卡 一句话 新建 角色' },
  { id: 'char-export', label: '导出角色卡与模板', path: '登场角色', tab: 'characters', anchor: 'char-toolbar', keywords: '导出 角色卡 备份 png json 分享' },
  { id: 'char-model-bind', label: '角色专属接口配置档绑定', path: '登场角色', tab: 'characters', keywords: '导演 多模型 绑定 配置档 profile 角色模型' },
  { id: 'char-inner-thought', label: '角色私密内心独白开关', path: '登场角色', tab: 'characters', keywords: '内心独白 动机 思考 导演 innerthought' },
  { id: 'char-stage', label: '角色情绪差分立绘 / 舞台模型', path: '登场角色', tab: 'characters', keywords: '立绘 差分 表情 舞台 vn vrm 头像' },
  { id: 'char-voice', label: '角色专属音色绑定', path: '登场角色', tab: 'characters', keywords: '音色 语音 tts 声线 配音' },

  // 角色与世界 → 我的面具
  { id: 'personas', label: '切换 / 新建我的面具', path: '我的面具', tab: 'personas', keywords: '面具 persona 身份 我 主角' },
  { id: 'persona-ai', label: 'AI 生成面具与头像', path: '我的面具', tab: 'personas', keywords: '面具 ai 生成 头像 设定' },

  // 角色与世界 → 世界书
  { id: 'import-wb', label: '导入 / 新建世界书', path: '世界书', tab: 'worldbooks', anchor: 'wb-toolbar', keywords: '导入 世界书 worldbook lorebook 设定 json' },
  { id: 'wb-compress', label: '超大世界书无损瘦身 / AI 提炼', path: '世界书', tab: 'worldbooks', anchor: 'wb-toolbar', keywords: '压缩 瘦身 提炼 大世界书 token 预算 80万字' },
  { id: 'wb-entries', label: '世界书词条关键词与触发深度', path: '世界书', tab: 'worldbooks', keywords: '词条 关键词 正则 触发 深度 常驻 蓝灯 绿灯' },
  { id: 'wb-budget', label: '世界书字数 / Token 双预算', path: '接口与模型', tab: 'api', anchor: 'api-generation', keywords: '世界书 预算 token 字数 竞价 worldbookbudget' },

  // 剧场与规则 → 剧情玩法
  { id: 'plot-dm', label: '剧情玩法与阶段目标（DM）', path: '剧情玩法', tab: 'plot', keywords: '剧情 大纲 目标 玩法 dm 跑团 导演' },
  { id: 'plot-relay', label: '聚光灯分角接力（多人同场）', path: '剧情玩法', tab: 'plot', keywords: '多人 同场 接力 聚光灯 relay 群聊 发言' },
  { id: 'plot-trpg', label: 'TRPG 跑团检定与暗骰规则', path: '剧情玩法', tab: 'plot', keywords: 'trpg coc dnd 骰子 检定 暗骰 跑团' },
  { id: 'plot-world-state', label: '世界账本与时间线锚点', path: '剧情玩法', tab: 'plot', keywords: '世界账本 地点 天气 在场 时间线 纪年 战争迷雾' },

  // 剧场与规则 → 剧情记忆
  { id: 'memory-summary', label: '手动总结与幕志封存', path: '剧情记忆', tab: 'memory', keywords: '记忆 总结 摘要 幕志 封存 episode 账本' },
  { id: 'memory-rag', label: 'RAG 历史检索与语义向量', path: '剧情记忆', tab: 'memory', keywords: 'rag 检索 bm25 embedding 向量 混合记忆' },
  { id: 'memory-facts', label: '事实账本查看与维护', path: '剧情记忆', tab: 'memory', keywords: '事实 账本 锚点 别名 pinned 结清 记忆' },
  { id: 'memory-cross', label: '跨存档共享记忆与防剧透', path: '剧情记忆', tab: 'memory', keywords: '跨存档 共享 往事 平行线 剧透 时间线' },
  { id: 'memory-auto-ledger', label: '后台自动总结与记忆护卫开关', path: '接口与模型', tab: 'api', anchor: 'api-advanced', keywords: '自动总结 记忆护卫 autofactguard autosummary 后台' },

  // 模型与媒体 → 接口与模型
  { id: 'api-conn', label: 'API Key / 接口地址 / 模型选择', path: '接口与模型', tab: 'api', anchor: 'api-connection', keywords: 'api key baseurl url 模型 model 测试 连接 本地 ollama lm studio claude gemini' },
  { id: 'api-probe', label: '接口连通性探测与 CORS 诊断', path: '接口与模型', tab: 'api', anchor: 'api-connection', keywords: '探测 测速 诊断 cors 鉴权 401 403 握手' },
  { id: 'api-protocol', label: '协议类型（OpenAI / Claude / Gemini）', path: '接口与模型', tab: 'api', anchor: 'api-connection', keywords: '协议 openai anthropic claude gemini prompt caching' },
  { id: 'api-profiles', label: '多接口配置档切换与管理', path: '接口与模型', tab: 'api', anchor: 'api-connection', keywords: '配置档 切换 profile 多模型 备用接口' },
  { id: 'api-ctx', label: '上下文长度 / 温度 / 回复字数控制', path: '接口与模型', tab: 'api', anchor: 'api-generation', keywords: '上下文 context window 温度 temperature max_tokens 字数 预算 replylength' },
  { id: 'api-timeout', label: '流式首字等待超时上限', path: '接口与模型', tab: 'api', anchor: 'api-generation', keywords: '超时 timeout 等待 慢模型 首字 流式' },
  { id: 'api-sidecar', label: '旁路小模型（Sidecar 任务分档）', path: '接口与模型', tab: 'api', anchor: 'api-sidecar', keywords: '旁路 小模型 sidecar 分档 摘要 独白 接话' },
  { id: 'api-adv', label: '高级采样（top_p / min_p / 重复惩罚）', path: '接口与模型', tab: 'api', anchor: 'api-advanced', keywords: '高级 采样 top_p min_p 重复惩罚 repetition penalty 复读' },
  { id: 'api-proxy', label: '本地跨域代理与请求模式', path: '接口与模型', tab: 'api', anchor: 'api-advanced', keywords: '代理 proxy cors 跨域 中转 直连' },
  { id: 'api-balance', label: '账户余额查询 / 峰谷定价', path: '接口与模型', tab: 'api', anchor: 'api-balance', keywords: '余额 账户 额度 查询 峰谷 定价 价格 错峰 成本' },
  { id: 'api-presets', label: '场景 / 硬件一键预设', path: '接口与模型', tab: 'api', anchor: 'api-generation', keywords: '一键预设 8g 显存 核显 云端 省流 coc dnd' },

  // 模型与媒体 → 生图与语音
  { id: 'media-image', label: '生图接口与分镜导演', path: '生图与语音', tab: 'media', keywords: '生图 画画 图像 分镜 配图 flux sd image' },
  { id: 'media-tts', label: '语音朗读（TTS）接口与音色', path: '生图与语音', tab: 'media', keywords: '语音 tts 音色 朗读 自动朗读 autoread 配音' },
  { id: 'media-stt', label: '语音输入（STT）识别接口', path: '生图与语音', tab: 'media', keywords: '语音输入 stt 听写 麦克风 识别 whisper' },
  { id: 'media-ambient', label: '环境声景与 BGM 音量', path: '生图与语音', tab: 'media', keywords: '声景 bgm 音乐 雨声 壁炉 风声 酒馆 音量' },
  { id: 'media-backdrop', label: '自定义剧场背景壁纸（4:3 PC / 9:20 手机）', path: '生图与语音', tab: 'media', anchor: 'media-backdrop', keywords: '背景 壁纸 素材 导入 4:3 9:20 横屏 竖屏 ui' },

  // 剧场与规则 → 预设编排
  { id: 'preset-template', label: '场景预设模板（默认 / 强遵守沉浸 / 跑团 DM / 极简）', path: '剧场与规则 · 预设编排', tab: 'preset', keywords: '预设 preset 模板 强遵守 沉浸 反说教 防抢戏 预填 prefill 跑团 dm @d 深度 编排 破限' },
  { id: 'preset-order', label: '系统提示词区块顺序与注入深度', path: '剧场与规则 · 预设编排', tab: 'preset', keywords: '顺序 提示词 区块 prompt 深度 system 强化块' },

  // 外观与系统 → 界面与正文
  { id: 'text-regex', label: '正文正则替换 / 显示清洗', path: '界面与正文', tab: 'text', keywords: '正则 清洗 替换 显示 规则 regex' },
  { id: 'reading-prefs', label: '正文阅读：字号 / 行高 / 阅读宽度 / 字体', path: '界面与正文', tab: 'text', anchor: 'reading-prefs', keywords: '字号 字体 行高 行距 阅读 宽度 正文 排版 放大 缩小 serif' },
  { id: 'action-bar', label: '消息操作条：按钮显隐与上下排序', path: '界面与正文', tab: 'text', anchor: 'action-bar', keywords: '操作条 按钮 排序 显示 隐藏 继续写 接话 重新生成 朗读 播放' },
  { id: 'ui-skins', label: 'UI 皮肤方案与接入现成 UI（CSS / JSON）', path: '界面与正文', tab: 'text', anchor: 'ui-skins', keywords: 'ui 皮肤 主题 羊皮卷 樱花 导入 css json 外部接入 星夜 晨雾' },

  // 外观与系统 → 扩展面板
  { id: 'extensions', label: '侧栏沙盒扩展面板（行囊 / 状态栏 / ext_ctx 回传）', path: '外观与系统 · 扩展面板', tab: 'extensions', keywords: '扩展 插件 沙盒 侧栏 背包 状态栏 extension ext_ctx 回传 ai生成' },
  { id: 'extensions-pack', label: '模组包安装与体检修复', path: '扩展面板', tab: 'extensions', keywords: '模组包 starlorepack 安装 体检 lint 修复 示例包' },

  // 外观与系统 → 同步与关于
  { id: 'sync-pair', label: '多端配对与自动同步', path: '同步与关于', tab: 'sync', keywords: '同步 配对 自动同步 slp 多端 局域网 加密' },
  { id: 'sync-export', label: '导入导出全量备份文件', path: '同步与关于', tab: 'sync', keywords: '备份 导出 导入 json 全量 恢复 迁移 文件' },
  { id: 'sync-room', label: '联机同房自建中转配置', path: '同步与关于', tab: 'sync', keywords: '联机 房间 中转 relay worker docker' },
  { id: 'enter-key', label: '回车键（Enter）发送 / 换行设置', path: '同步与关于', tab: 'sync', anchor: 'enter-key', keywords: 'enter 回车 换行 发送 快捷键 输入' },
  { id: 'sync-update', label: '检查版本更新与关于信息', path: '同步与关于', tab: 'sync', keywords: '更新 版本 关于 changelog 许可证 mit' },
];

/** 根据关键词检索设置项，支持空格分词 AND 匹配 */
export function searchSettings(query: string, limit = 8): SettingSearchItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const parts = q.split(/\s+/).filter(Boolean);
  return SETTINGS_SEARCH_INDEX.filter((item) => {
    const hay = `${item.label} ${item.path} ${item.keywords}`.toLowerCase();
    return parts.every((p) => hay.includes(p));
  }).slice(0, limit);
}
