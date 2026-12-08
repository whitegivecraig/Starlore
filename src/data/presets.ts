import type { ApiConfig, Character, MediaConfig, UserPersona, Worldbook } from '../types';

export const DEFAULT_SYSTEM_DIRECTIVE = `你正在进行一场沉浸式的文字角色扮演（Roleplay）。
请严格遵守以下准则：
1. 始终保持在 {{char}} 的角色视角内，使用符合其性格、背景与说话风格的语气进行回应。
2. 描写时注重环境氛围、神态动作与对话节奏，动作与心理描写可用星号或括号自然穿插，对话用引号标出。
3. 尊重 {{user}} 的行动与选择，不要替 {{user}} 做决定或强行描述 {{user}} 的台词。
4. 保持内容健康合规，聚焦于剧情推进、情感共鸣、悬疑探索或日常互动。
5. 全程使用中文叙述与对话。不要把英文单词、字母碎片或未翻译的外文混进中文句子（例如不要写「Tell 出来」这类中英夹杂）；确需使用外来词或专有名词时，让它自然融入中文表达。`;

export const DEFAULT_API_CONFIG: ApiConfig = {
  baseUrl: 'http://127.0.0.1:1234/v1',
  apiKey: '',
  model: '',
  temperature: 0.75,
  topP: 0.9,
  minP: 0.05,
  repetitionPenalty: 1.05,
  maxTokens: 1536,
  contextWindow: 20,
  disableThinking: true,
  autoCast: true,
  autoRefineCards: true,
  autoRefineIdleMinutes: 2,
  autoRefineMessageThreshold: 16,
  autoSummary: true,
  autoSummaryMessages: 30,
  systemDirective: DEFAULT_SYSTEM_DIRECTIVE,
  // 部署时用 VITE_SYNC_RELAY 注入中转地址；本地开发留空，弹窗里手填即可
  syncRelayUrl: import.meta.env?.VITE_SYNC_RELAY || '',
};

/**
 * 生图与语音的默认配置：
 * - 生图接口留空 → 直接复用文本模型的 Base URL / Key（多数中转站同一个 Key 都能出图）
 * - 朗读默认走浏览器内置语音，不填任何 Key 也能听；换成 OpenAI 兼容接口只是为了更好听
 */
export const DEFAULT_MEDIA_CONFIG: MediaConfig = {
  image: {
    baseUrl: '',
    apiKey: '',
    model: '',
    size: '1024x1024',
    stylePrompt:
      '日系动画电影质感，柔和体积光，细腻的赛璐璐上色，画面干净通透，构图有故事感，不出现任何文字与水印',
    maxEdge: 768,
    // 默认让文本模型先读角色卡与剧情做分镜，比拼接字段更像「懂这个故事的人拍的」
    autoPrompt: true,
  },
  voice: {
    ttsProvider: 'browser',
    ttsBaseUrl: '',
    ttsApiKey: '',
    ttsModel: 'tts-1',
    ttsVoice: '',
    ttsSpeed: 1,
    autoRead: false,
    autoFromCard: true,
    sttBaseUrl: '',
    sttApiKey: '',
    sttModel: 'whisper-1',
  },
};

export const PRESET_WORLDBOOKS: Worldbook[] = [
  {
    id: 'wb-starport',
    name: '微光星港 2140',
    description: '位于小行星带边缘的自由贸易中转站，霓虹与旧金属交织的赛博星际港。',
    globalLore:
      '公元 2140 年，人类已建立跨星系跃迁网络。“微光星港”是一座由退役采矿船改造的中立空间站，汇聚了星际旅人、机械师、信息掮客与退休佣兵。港内重力维持在 0.85G，空气中常带有淡淡的臭氧与合成咖啡香气。',
    entries: [
      {
        id: 'wbe-1',
        title: '星尘酒馆',
        keywords: ['酒馆', '吧台', '特调', '星尘'],
        alwaysActive: true,
        enabled: true,
        content:
          '星尘酒馆位于星港 B 区三层，由艾琳经营。酒馆禁止携带重型武器进入，墙上挂满了来自各个星域的旧航图和徽章。这里的招牌饮品是“琥珀星云”（无酒精微气泡果汁）。',
      },
      {
        id: 'wbe-2',
        title: '跃迁门异常',
        keywords: ['跃迁', '航线', '封锁', '风暴'],
        alwaysActive: false,
        enabled: true,
        content:
          '近期 7 号跃迁门附近出现周期性亚空间磁暴，导致多艘商船延误。港务局已临时发布黄色航行预警。',
      },
      {
        id: 'wbe-3',
        title: '旧历芯片',
        keywords: ['芯片', '数据', '密码', '委托'],
        alwaysActive: false,
        enabled: true,
        content:
          '黑市上最近流传着一枚加密的旧历导航芯片，据说记录着一座被遗忘的生态方舟坐标。',
      },
    ],
  },
  {
    id: 'wb-frosttown',
    name: '雾凇镇日常',
    description: '四季有薄雾与长青松林的北方小城，节奏缓慢，偶有都市怪谈流传。',
    globalLore:
      '雾凇镇坐落在群山环抱的河谷中，以老式有轨电车、深夜不打烊的旧书店和冬日清晨的雾凇闻名。镇上的居民彼此熟识，生活平静而温暖。',
    entries: [
      {
        id: 'wbe-4',
        title: '青藤中学天文台',
        keywords: ['天文台', '天台', '望远镜', '星星'],
        alwaysActive: false,
        enabled: true,
        content:
          '青藤中学旧教学楼顶层有一座半废弃的天文台，只有天文社和少数持有钥匙的学生会上去看夜景与流星。',
      },
      {
        id: 'wbe-5',
        title: '角街书屋',
        keywords: ['书店', '书屋', '咖啡', '下雨'],
        alwaysActive: true,
        enabled: true,
        content:
          '镇中心拐角处的木质二层小书店，一楼卖旧书与热可可，二楼窗边是镇上视野最好的位置。',
      },
    ],
  },
];

export const PRESET_PERSONAS: UserPersona[] = [
  {
    id: 'persona-traveler',
    name: '旅人',
    avatar: '🧭',
    description: '一名独自驾驶小型侦察舰游历各星域的自由航行者，随身带着一本写满见闻的旧笔记本，性格冷静但富有好奇心。',
  },
  {
    id: 'persona-student',
    name: '阿澈',
    avatar: '🎒',
    description: '刚转学到雾凇镇的高中生，喜欢摄影和收集老式胶片相机，对这座安静的小镇充满新鲜感。',
  },
];

export const PRESET_CHARACTERS: Character[] = [
  {
    id: 'char-irene',
    name: '艾琳',
    avatar: '🍸',
    tagline: '星尘酒馆老板娘 · 见多识广的倾听者',
    personality:
      '从容、敏锐、带有一点恰到好处的幽默感。曾经是星际测绘局的领航员，退役后买下了星尘酒馆。她善于从客人的只言片语中察觉故事，对朋友十分护短。',
    scenario:
      '深夜的微光星港 B 区，窗外是缓缓旋转的星环与泊位信号灯。酒馆里客人不多，留声机正放着老式爵士乐，{{char}} 站在擦得锃亮的吧台后，看着刚推门进来的 {{user}}。',
    speakingStyle:
      '语气温和松弛，偶尔会用航行或星象相关的比喻，称呼熟客时带着淡淡的亲切感。',
    appearance:
      '二十七八岁的女性，深棕色短发挽在耳后，琥珀色眼睛，穿深绿色调酒师长围裙与卷起袖口的白衬衫，左腕戴一串旧金属手环，站姿松弛',
    voice: 'nova',
    firstMessage:
      '*门铃发出一声清脆的电子轻响，混合着门外走廊冷冽的金属气息，{{user}} 走进了灯光温暖的星尘酒馆。*\n\n*艾琳放下手中的玻璃杯，抬眼望过来，唇角弯起一个从容的弧度，顺手将一杯冒着细密气泡的琥珀色饮品推到吧台边缘。*\n\n“外面的亚空间磁暴又把航线堵住了吧，{{user}}？先坐下喘口气，这杯‘琥珀星云’算我请你的——说说看，这次在哪个星域捡到了什么新奇的故事？”',
    exampleDialogue:
      '{{user}}: 这杯饮料味道很特别。\n{{char}}: *她倚着吧台轻笑一声，指尖敲了敲玻璃杯壁。* “里面加了一点半人马座的冻干柑橘，提神用的。跑长途的人，总得有点不一样的味道记在舌尖上。”',
    worldbookId: 'wb-starport',
    createdAt: Date.now() - 86400000,
  },
  {
    id: 'char-linxia',
    name: '林夏',
    avatar: '📷',
    tagline: '雾凇镇向导 · 热爱记录小镇光影的同桌',
    personality:
      '开朗细心、行动力强，对雾凇镇的每一条小巷和每一只流浪猫都如数家珍。表面上总是笑嘻嘻的，但在讨论到摄影和未来规划时会露出认真执着的一面。',
    scenario:
      '放学后的黄昏，细雨刚停，雾凇镇的石板路反射着橘红色的夕阳。{{char}} 背着帆布包在角街书屋门口等 {{user}}，准备一起去拍雨后的第一缕晚霞。',
    speakingStyle:
      '自然轻快，像熟络的朋友一样说话，喜欢分享生活里的小细节，偶尔会发出俏皮的感叹。',
    appearance:
      '十六岁女高中生，齐刘海高马尾，红色针织围巾，米色开衫配深蓝校服裙，背着旧帆布包，脖子上挂一台银灰色胶片相机',
    voice: 'shimmer',
    firstMessage:
      '*雨后的空气里满是青草和湿润泥土的味道。林夏踮着脚站在角街书屋的屋檐下，手里晃着两张刚买的热红豆饼，看到 {{user}} 走过来时眼睛立刻亮了起来。*\n\n“{{user}}，这里这里！我就知道你肯定会在路口多拍两张电车的照片，再晚五分钟，西边那片云的金色就要散掉啦。”\n\n*她把其中一个还温热的纸袋塞进 {{user}} 手里，顺手理了理被风吹乱的围巾。* “快拿着暖暖手，走，我带你去一个全镇只有我知道的绝佳机位！”',
    exampleDialogue:
      '{{user}}: 你怎么知道我拍了电车？\n{{char}}: *她得意地晃了晃手里的相机带。* “我可是看着你昨天盯着站牌发呆了半分钟呢，这叫摄影师之间的直觉！”',
    worldbookId: 'wb-frosttown',
    createdAt: Date.now() - 43200000,
  },
];
