/**
 * 新手教程步骤（首次启动自动弹一次，之后可随时重看）。
 * 只放「第一次用必须知道」的流程，深入功能仍由玩家自己探索。
 */

export type OnboardingIcon = 'sparkles' | 'plug' | 'play' | 'book' | 'brain' | 'package' | 'wand';

export interface OnboardingStepAction {
  label: string;
  /** settings：跳到设置页对应标签；butler：直接打开 AI 管家 */
  kind: 'settings' | 'butler';
  /** kind=settings 时的目标标签，如 api / characters */
  tab?: string;
  /** kind=settings 时定位到的设置锚点，如 api-connection */
  anchor?: string;
  /** kind=settings 时自动展开「快速接入向导」（SetupWizard） */
  openWizard?: boolean;
}

export interface OnboardingStep {
  id: string;
  title: string;
  icon: OnboardingIcon;
  /** 正文分段：每段独立成自然段 */
  body: string[];
  /** 一句话提示，单独高亮展示 */
  tip?: string;
  /** 步骤内可执行的跳转按钮（如「去配置模型」） */
  actions?: OnboardingStepAction[];
}

export const ONBOARDING_STEPS: OnboardingStep[] = [
  {
    id: 'welcome',
    title: '欢迎来到星语剧场',
    icon: 'sparkles',
    body: [
      '星语剧场（Starlore）是一个本地优先的文字角色扮演桌面端：你的角色卡、世界书、存档与长期记忆都只存在这台设备上，不经过任何服务器。',
      '界面分三栏：左边是「剧情存档与分支」，中间是聊天，右边是「本场档案」。打开就已内置一套完整跑团预设《潮汐之下》——导演、七位关键 NPC、世界书与三幕剧情大纲都在里面，可以零配置直接开聊。',
    ],
    tip: '不需要注册账号，关掉再打开进度还在原处。',
  },
  {
    id: 'model',
    title: '第一步：接一个模型',
    icon: 'plug',
    body: [
      '打开「设置 → 模型与引擎 → 接口与模型」。本地跑 LM Studio / Ollama 就填 http://127.0.0.1:1234/v1；用云端中转就填对应地址和 API Key。',
      '拿不准参数就别手调：「硬件预设」能按机型一键套用采样、上下文与超时策略（核显档会把首字等待放宽到 5 分钟）。没接模型也能先浏览卡片与世界书，不耽误。',
    ],
    tip: '默认首字超时 120 秒，集显本地模型通常够用；真卡死了再自己收紧。',
    actions: [{ label: '去配置模型', kind: 'settings', tab: 'api', anchor: 'api-connection', openWizard: true }],
  },
  {
    id: 'play',
    title: '选一个角色开聊',
    icon: 'play',
    body: [
      '在「设置 → 角色与面具 → 登场角色」点任意角色即可设为当前；聊天页顶部也能随时切换。',
      '《潮汐之下》的默认开局是「🎬 导演」：它会把 {{user}} 当作一名新觉醒的引潮者，在晚高峰的地铁口开场，第一句话就会称呼你的名字。想换视角，就在左侧「新建存档」另起一条线。',
    ],
    tip: '开场白只是引子——你可以立刻打断导演，改用自己的节奏推进。',
  },
  {
    id: 'worldbook',
    title: '世界书与正文规则',
    icon: 'book',
    body: [
      '世界书决定「什么场合注入什么设定」：关键词触发、深度插入、逻辑门（and_any）与条件词条都在这里，条目命中时才会占用上下文。',
      '正文规则负责排版，例如把「」统一成中文引号、清掉调试标记，每条都能单独开关。',
    ],
    tip: '内置世界书里搜「导演手册」：那是给 AI 的三幕大纲与主持人脚本，相当于随包附赠的 GM 笔记。',
  },
  {
    id: 'memory',
    title: '存档、分支与长期记忆',
    icon: 'brain',
    body: [
      '左侧列表管理多条存档：每条都是独立剧情线，可以自由分支、改名与删除。',
      '右栏「记忆」用来写不可推翻的硬设定（比如已经签下的停火协议），AI 每一轮都会读到，比在对话里反复提醒稳定得多。',
    ],
    tip: '长对话建议在记忆面板先写一条「已确认事实」，后文就不会自相矛盾。',
  },
  {
    id: 'import',
    title: '导入、导出与模组',
    icon: 'package',
    body: [
      '「设置 → 角色与面具 → 登场角色 → 示例库 → 模组工坊」里可以直接安装 .starlorepack 模组包（我们导出的 tide-below.starlorepack 就是这种）。',
      '其它平台的数据也认：把 SillyTavern / TavernAI / Chub 的角色卡（PNG 或 JSON，含卡内 character_book）或独立导出的 Lorebook 世界书丢进来，应用会先识别平台指纹、自动适配成内部格式再安装，并在摘要里注明来源；装好后照样能参与版本检测与模组体检。',
      '会话存档可以导出为 starlore-session-bundle-v1，一次带走角色、世界书、剧情目标与全部消息，换机或分享都方便。',
    ],
    tip: '记得用「导出存档」留个底，换机或分享时一条 bundle 全带走。',
  },
  {
    id: 'butler',
    title: '最后：让 AI 管家帮你体检',
    icon: 'wand',
    body: [
      '配好模型后，按 Ctrl/Cmd + K（或点顶栏的「AI 管家」）打开工作台。它打开后第一件事，就是按你当前的配置列出「推荐开启」清单：哪些开关值得开、为什么，点一下就跳转或直接开启。',
      '之后你也可以直接提需求：改设置、做预设 / 角色卡 / 世界书、给模组做静态体检，全部先预览再确认应用，支持一键撤销。',
    ],
    tip: '新手最该先点的两个推荐：接模型、加正文排版规则。',
    actions: [{ label: '打开 AI 管家', kind: 'butler' }],
  },
];
