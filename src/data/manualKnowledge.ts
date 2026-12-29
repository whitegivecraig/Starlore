import type { SettingsTabId } from '../utils/agentWorkbench.ts';
import { buildWeightedQueryTokens, scoreBm25, tokenize } from '../utils/bm25.ts';
import { fuzzyCharScore, normalizeFuzzyQuery } from '../utils/fuzzyText.ts';

/**
 * 内置使用手册知识库。
 *
 * 切片来源：`SettingsModal.tsx` 的 `SETTING_SEARCH_INDEX`（15 条设置项）+ `docs/` 三篇机制文档
 * + 实测确认的常见坑。检索复用 `bm25.ts` 的中文 BM25，每次只召回 Top 3~5 条控制 Token。
 *
 * 纯数据 + 纯函数，无 DOM 依赖，可在 `node --test` 里直接跑。
 */

export type ManualCategory =
  | '角色与世界'
  | '接口与模型'
  | '剧情与记忆'
  | '媒体与语音'
  | '界面与同步'
  | '排错';

export interface ManualSlice {
  id: string;
  title: string;
  category: ManualCategory;
  /** 检索用关键词，空格分隔；命中权重高于正文 */
  keywords: string;
  /** 给人看、也给模型读的正文 */
  content: string;
  /** 可跳转的设置页 */
  tab?: SettingsTabId;
  /** 设置页内的锚点，用于精确滚动定位 */
  anchor?: string;
}

export const MANUAL_SLICES: ManualSlice[] = [
  // ───────────── 角色与世界 ─────────────
  {
    id: 'import-char',
    title: '导入酒馆角色卡（PNG / JSON）',
    category: '角色与世界',
    keywords: '导入 角色卡 png json sillytavern chub tavern 酒馆 v2 v3',
    content:
      '在「登场角色」顶部工具栏点导入，支持 SillyTavern 的 PNG 角色卡（头像藏在图片 tEXt 块里）与 JSON 卡。' +
      'V2 / V3 规范都认，V3 的 assets 多资产与群聊专属开场白暂未完整支持。' +
      '导入后角色会进「登场角色」列表，可再手动编辑设定。',
    tab: 'characters',
    anchor: 'char-toolbar',
  },
  {
    id: 'ai-char',
    title: 'AI 一句话生成角色卡',
    category: '角色与世界',
    keywords: 'ai 生成 建卡 一句话 新建 角色 捏人',
    content:
      '「登场角色」工具栏里可以让模型根据一句话描述生成整张角色卡（定位、性格、说话风格、场景、开场白）。' +
      '需要先在「接口与模型」配好可用的文本模型；未配置时按钮会提示先连接接口。',
    tab: 'characters',
    anchor: 'char-toolbar',
  },
  {
    id: 'personas',
    title: '切换 / 新建我的面具',
    category: '角色与世界',
    keywords: '面具 persona 身份 我 用户 扮演',
    content:
      '「我的面具」是用户（你）在剧情里的身份，可建多个并随时切换。' +
      '多人同场模式下，不同面具的发言都会进上下文并按发言人加前缀；单线模式只保留当前面具的发言。',
    tab: 'personas',
  },
  {
    id: 'import-wb',
    title: '导入 / 新建世界书',
    category: '角色与世界',
    keywords: '导入 世界书 worldbook lorebook 设定 词条 新建',
    content:
      '「世界书」承载世界观总纲与按需触发的设定条目。可导入 SillyTavern 风格的世界书 JSON，也可手动新建。' +
      '每个存档可以绑定一本世界书；存档未绑定时会自动继承主角角色卡自带的世界书。',
    tab: 'worldbooks',
    anchor: 'wb-toolbar',
  },
  {
    id: 'worldbook-trigger',
    title: '世界书触发机制（正则 / 扫描深度 / 概率 / 递归 / @D）',
    category: '角色与世界',
    keywords: '世界书 触发 关键词 正则 regex 扫描深度 概率 递归 注入顺序 order 深度插入 @D',
    content:
      '条目命中逻辑在 worldbookMatch.ts：常驻激活（alwaysActive）之外的条目靠关键词命中。' +
      '关键词可写成 /吧台|柜台/i 形式的正则，或打开条目上的「正则」开关；正则写错会自动退回子串匹配，不会让整条设定失效。' +
      '扫描深度只看最近 N 条消息（0 = 扫全部历史）。order 小的先注入。' +
      '概率 0~100 用「最后一条消息 id + 条目 id」做稳定哈希，同一条消息反复重生成结果不变。' +
      '命中条目的内容可以再触发别的条目，最多递归两层。' +
      '@D 深度插入可把条目按深度插进对话历史的指定位置。',
    tab: 'worldbooks',
  },
  {
    id: 'macro',
    title: '宏引擎与轻量变量（MVU）',
    category: '角色与世界',
    keywords: '宏 macro 变量 mvu setvar getvar roll random 替换 占位符',
    content:
      '提示词与正文支持 {{char}}、{{user}}、{{time}}、{{date}}、{{weekday}}、{{random:a,b,c}}、{{pick:...}}、' +
      '{{roll:1d20}} / {{roll:2d6+3}}、{{lastMessage}}、{{lastUserMessage}}、{{lastCharMessage}}、' +
      '{{getvar::key}}、{{setvar::key::val}}、{{addvar::key::num}}、{{incvar::key}}、{{decvar::key}} 与 {{// 注释}}。' +
      '回复侧会自动识别正文里的 {{setvar::...}} 与 <UpdateVariable>...</UpdateVariable>（支持 _.set / _.add / k = v），' +
      '剥离标签后随消息存档，重生成、删消息与分支回滚都能正确还原变量。',
  },

  // ───────────── 接口与模型 ─────────────
  {
    id: 'api-conn',
    title: 'API Key / 接口地址 / 模型选择',
    category: '接口与模型',
    keywords: 'api key baseurl url 模型 model 测试 连接 本地 ollama lm studio claude gemini 接口地址',
    content:
      '「接口与模型 → 接口连接」填 Base URL 与 API Key（支持明文显隐与一键粘贴，避开部分安卓安全键盘拦截），点「拉取模型列表」可自动识别模型名（留空时优先挑 qwen 系）。' +
      '云端接口内置 DeepSeek / 硅基流动 / 智谱 GLM / 通义千问 / OpenRouter 等常用预设；本地推理（LM Studio / Ollama）见「本地推理接入与调优」条目。' +
      '出于安全，AI 管家工作台不允许读写 API Key、接口地址与模型名，只能由你手动填。',
    tab: 'api',
    anchor: 'api-connection',
  },
  {
    id: 'api-ctx',
    title: '上下文长度 / 温度 / 世界书字数预算',
    category: '接口与模型',
    keywords: '上下文 context window 温度 temperature max_tokens 字数 预算 worldbookbudget maxpromptchars 回复长度',
    content:
      '常用生成参数：温度 0~1.5（默认 0.75，越高越发散）；回复长度 maxTokens 128~8192（默认 1536）；' +
      '上下文窗口 contextWindow 4~100 条（默认 20，超出的更早消息会被裁掉并交给 RAG 捞回）。' +
      '单次提示词字数上限 maxPromptChars 0~200000（0 = 不限，默认 24000）；' +
      '世界书字数预算 worldbookBudget 0~50000（0 = 不限，默认 3600）。' +
      '预算调小后，超额的设定条目会被静默裁掉——用「本轮上下文透视」能看到具体被裁了哪几条。',
    tab: 'api',
    anchor: 'api-generation',
  },
  {
    id: 'api-adv',
    title: '高级采样 / 代理 / 后台自动总结',
    category: '接口与模型',
    keywords: '高级 采样 top_p min_p 重复惩罚 代理 cors 余额 自动总结 自动优化 思考 disableThinking',
    content:
      '高级采样：topP 0.5~1（默认 0.9）、minP 0~0.2（默认 0.05）、重复惩罚 1~1.3（默认 1.05）。' +
      '注意 minP、重复惩罚与「关闭思考」这三项只对本地服务发送，云端接口不会收到这些字段。' +
      '跨域代理地址在「接口连接」卡里；页面底部是合并的「账户余额与峰谷定价」卡，余额查询地址也在其中。',
    tab: 'api',
    anchor: 'api-advanced',
  },
  {
    id: 'local-only-params',
    title: '排错：改了抗复读 / minP / 关闭思考 但云端接口没反应',
    category: '排错',
    keywords: 'minp 重复惩罚 抗复读 repetition_penalty repeat_penalty 关闭思考 disableThinking 云端 无效 没反应 不生效 本地',
    content:
      'minP（min_p）、抗复读（重复惩罚）与「关闭思考」（disableThinking）属于本地推理生态，' +
      '只对本地/局域网服务发送，云端接口收到不认识的字段可能直接 400，所以一律不发——' +
      '用云端接口时改它们没有任何效果，这不是 bug。云端想调发散度请用温度与 topP。' +
      '本地也要注意后端差异：llama.cpp / LM Studio 认 repeat_penalty，vLLM / TGI 认 repetition_penalty，' +
      'Ollama 的 /v1 只认 presence/frequency 两个惩罚字段。应用会自动按端口识别后端，' +
      '识别错了可以在「设置 → 模型与媒体 → 接口与模型 → 常用生成与上下文预算 → 采样后端」手动指定；面板上会直接显示当前发的是哪些字段。',
    tab: 'api',
    anchor: 'api-advanced',
  },
  {
    id: 'repetition-loop',
    title: '排错：角色开始复读、车轱辘话、整段抄上一轮',
    category: '排错',
    keywords: '复读 重复 车轱辘 循环 一直说同一句 重复上一句 卡住 repeat dry',
    content:
      '小模型（4B 一类）在长上下文里会自我强化：上文全是自己写过的句子，下一轮就照着抄。三个可调的地方：' +
      '①「设置 → 模型与媒体 → 接口与模型 → 常用生成与上下文预算 → 抗复读强度」选「温和」或「强」，会按后端分别发 repeat_penalty、回看窗口、presence/frequency，' +
      'llama.cpp 还会发 DRY 采样器（专门惩罚连续重复的 token 序列）；' +
      '②「采样后端」确认识别对不对——字段名发错了会被静默忽略，看起来调了其实没生效。' +
      '另外两条不是参数能解决的：删掉已经复读的那几条回复（留着会被继续当范文喂回去），以及检查角色卡的「对话示例」是否本身就带这套句式。',
    tab: 'api',
    anchor: 'api-generation',
  },
  {
    id: 'stream-timeout',
    title: '排错：回复迟迟不出来 / 出到一半被截停',
    category: '排错',
    keywords: '超时 截停 首字 首字延迟 预填充 prefill 集显 核显 本地 慢 等待 timeout 卡住',
    content:
      '过去首字到达前与出字之后共用同一个写死的 45 秒空闲判定：核显跑本地模型，光加载加提示词预填充就可能超过一分钟，' +
      '于是被当成「卡死」直接截停，一个字都拿不到。现在「设置 → 模型与媒体 → 接口与模型 → 常用生成与上下文预算 → 流式等待上限」可以分开调：' +
      '「首字等待上限」默认 120 秒，从发出请求到收到第一个字（思考过程也算）；' +
      '「字间空闲上限」默认 45 秒，已经开始出字后两个字之间允许的最长间隔。' +
      '两项填 0 表示一直等、只靠手动停止；它们按接口配置档各自保存，所以本地档可以放宽、云端档保持严格。' +
      '超时只会停下当前这一轮，已经写出来的内容会留在气泡里；首字等待超过 8 秒时气泡会显示「已等 N 秒」。',
    tab: 'api',
    anchor: 'api-generation',
  },
  {
    id: 'local-inference',
    title: '本地推理接入与调优（LM Studio / Ollama）',
    category: '接口与模型',
    keywords: '本地 推理 lm studio ollama llama.cpp vulkan rocm 显卡 跨域 cors 速度 慢 首字延迟',
    content:
      'LM Studio 启动 Local Server（默认 http://127.0.0.1:1234/v1）并勾选 Enable CORS；' +
      'Ollama 需设环境变量 OLLAMA_ORIGINS=* 后重启。' +
      'AMD 显卡务必用 Vulkan 后端而不是 ROCm：实测 RX 7800 XT 上 ROCm 会让 prefill 回退 CPU，' +
      '速度降到 0.4 tok/s、首字延迟 18 秒；换 Vulkan 后 prefill 回到 78 tok/s、首字延迟接近 0。' +
      '建议同时开启 Flash Attention、并发设为 1、全层卸载。' +
      '思考型模型默认带 reasoning_effort: "none" 关掉思考；若正文为空可把回复长度上限调大到 1200 以上。',
    tab: 'api',
    anchor: 'api-connection',
  },
  {
    id: 'cors-proxy',
    title: '排错：接口报跨域 / CORS 被拦截',
    category: '排错',
    keywords: '跨域 cors 被拦截 代理 proxy 报错 failed to fetch 网络错误 workers',
    content:
      '纯前端直连时上游未开 CORS 会被浏览器拦截。两种解法：' +
      '本地开发或预览模式下 vite.config.ts 已内置 /__llm_proxy 代理，默认仅服务本机同源页面；' +
      '生产环境可部署仓库里的 workers/llm-proxy.js（Cloudflare Workers，零依赖），必须配置 PROXY_AUTH_TOKEN，' +
      '再把 Base URL 填成 https://<你的worker>.workers.dev/v1，并在应用中填写相同的代理访问令牌。' +
      'Worker 只做转发：校验令牌、补跨域头、透传 Authorization、原样回传 SSE 流式响应，不缓存也不落盘。',
    tab: 'api',
    anchor: 'api-connection',
  },
  {
    id: 'card-security',
    title: '外来剧本 / 角色卡的安全边界',
    category: '排错',
    keywords: '安全 投毒 外链 外链剧本 追踪 沙箱 正则 角色卡 社区 订阅源 同步码 隐私',
    content:
      '从别人那里拿到的角色卡、订阅源或同步码，内容一律当作「不可信」处理：' +
      '卡内文字会原样进入系统提示词，写得再离谱也只能影响模型表现，碰不到你的本机；' +
      '状态栏这类 HTML 卡片跑在只给 allow-scripts 的沙盒 iframe 里，读不到存档、密钥与主界面；' +
      '但卡片若想加载外部图片、字体或发请求，默认为拦截状态，卡片上方会出现「允许加载」提示，点过之后按域名记住。' +
      '导入角色卡时附带的正文正则默认是关闭的，需要你在「正文显示」里自己打开；卡内的外链立绘不会导入，避免打开卡片就向对方域名暴露 IP。' +
      '同步码导出时会自动清空接口密钥，接收方填入自己的 key 即可。',
    tab: 'characters',
  },
  {
    id: 'preset',
    title: '场景预设模板（默认 / 强遵守沉浸 / 跑团 DM / 极简）',
    category: '接口与模型',
    keywords: '预设 preset 模板 强遵守 沉浸 反说教 防抢戏 预填 prefill 跑团 dm 深度 编排 破限 提示词 顺序',
    content:
      '「剧场与规则 → 预设编排」决定各段提示词的组装顺序与角色（system / user / assistant），内置默认、强遵守沉浸剧场（immersive_strict，含 @D=1 深度强化、反说教与防抢戏）、跑团 DM、极简四套模板。' +
      '可一键追加常用强化块（含 @D=0 结尾 assistant 预填，遇不支持预填的接口会自动按协议降级重试），拖动排序或单独禁用。' +
      '改预设会直接影响每一轮请求的提示词结构，调完建议用「本轮上下文透视」确认实际注入结果。',
    tab: 'preset',
  },

  // ───────────── 剧情与记忆 ─────────────
  {
    id: 'plot',
    title: '剧情玩法与阶段目标（DM）',
    category: '剧情与记忆',
    keywords: '剧情 大纲 目标 玩法 dm 跑团 阶段 打卡 严格度',
    content:
      '「剧情玩法」可以给当前存档规定大致剧情与阶段目标，并选择严格度（宽松 / 均衡 / 严格）。' +
      '启用后模型会按阶段推进剧情，正文里的【剧情进度：序号】会自动给对应阶段打卡。' +
      '同一页还能开启跑团规则预设（见「跑团规则预设」条目）。',
    tab: 'plot',
  },
  {
    id: 'trpg',
    title: '跑团规则预设（无 / D&D 5e / CoC 7 版 / 通用骰子）',
    category: '剧情与记忆',
    keywords: '跑团 trpg 规则 骰子 dnd d20 龙与地下城 coc 克苏鲁 7版 通用骰子 custom 检定',
    content:
      '「剧情玩法」里的跑团预设有四个选项：不启用、D&D 5e、CoC 7 版、通用骰子（custom）。' +
      '启用后模型会按对应规则做检定与投骰，并在正文里给出判定过程。' +
      '想回到纯叙事，把预设改成「不启用」即可。',
    tab: 'plot',
  },
  {
    id: 'scene-mode',
    title: '场景模式：多人同场 / 单线隔离',
    category: '剧情与记忆',
    keywords: '场景模式 多人 同场 multi 单人 独白 单线 solo 隔离 面具 发言',
    content:
      '多人同场（multi）：场景里所有面具的发言都进上下文，按发言人加前缀区分。' +
      '单线隔离（solo）：只保留当前面具的发言，其他面具的旧发言只显示、不参与上下文。' +
      '切换后被隔离的发言条数可以在「本轮上下文透视」里看到。',
    tab: 'plot',
  },
  {
    id: 'memory',
    title: '手动总结与 RAG 历史检索',
    category: '剧情与记忆',
    keywords: '记忆 总结 摘要 rag embedding 向量 检索 召回 topk',
    content:
      '「剧情记忆」可以手动触发总结、查看与编辑当前存档的长期摘要，并配置 RAG。' +
      'RAG 召回条数可选 1 / 2 / 3 / 5 / 8（默认 3），也可整体关闭。' +
      '桌面端会走 Tauri 原生 SQLite FTS5 检索，Web 端退化为纯前端 BM25。',
    tab: 'memory',
  },
  {
    id: 'affection-scene',
    title: '好感度、变量微回执与场景状态档案',
    category: '剧情与记忆',
    keywords: '好感度 心情 情绪 关系 场景状态 本场档案 状态栏 变量 追踪 微回执 补算状态 手动修改',
    content:
      '顶部状态栏展示主角当前好感度分值与心情，AI 回复下方会用微回执芯片显示本轮好感与自定义变量变动（单轮好感波动带 ±12 防爆护栏）；' +
      '点击「本场档案」可筛选条目、就地编辑或删除自定义变量，漏更新时还能点「AI 补算状态」让模型补齐。',
    tab: 'characters',
  },
  {
    id: 'long-memory',
    title: '五段式长期摘要',
    category: '剧情与记忆',
    keywords: '长期记忆 摘要 五段式 自动总结 人设锚点 关系现状 关键事件 悬念 世界变化 共享记忆',
    content:
      '每攒够一定条数的新消息（可在「接口与模型 → 高级」调 8~120，默认 30），' +
      '在空闲且未打字、未生成时自动把「旧摘要 + 新剧情」合并成五段式摘要：' +
      '人设锚点 / 关系现状 / 关键事件 / 未解决悬念 / 世界变化。' +
      '总结按时间顺序增量推进：一次只把预算内的剧情喂给模型，水位只推进到真正读过的位置，' +
      '剩下的下一轮接着总结，不会跳过中段剧情；批量导入长剧情后会自动连跑几轮追上进度。' +
      '单份摘要的字数上限可在「剧情记忆」里自己调（1200–6000 字，默认 3000）：调大记得更细但更费 Token，调小更省上下文。' +
      '同一本世界书开启「共享记忆」后，各存档的最新摘要会互相注入提示词；剧情分支继承断点前的摘要。',
    tab: 'memory',
  },
  {
    id: 'rag',
    title: '本地 RAG：被裁掉的历史怎么捞回来',
    category: '剧情与记忆',
    keywords: 'rag 检索 裁剪 上下文窗口 超出 早期消息 bm25 fts5 向量 捞回',
    content:
      '当对话超出上下文窗口时，被裁掉的早期消息不会直接消失：系统会用 BM25 + 中英文双字切分' +
      '（桌面端另有 SQLite FTS5 与 Embedding 缓存）从中捞回最相关的几条，重新注入提示词。' +
      '所以很久以前提过的细节、物品、约定不会因为窗口滑动而彻底丢失。' +
      '召回条数在「剧情记忆」里调；完全不需要可以关掉。',
    tab: 'memory',
  },
  {
    id: 'auto-register',
    title: '剧情自动登记：新登场 / 新地点 / 剧情进度',
    category: '剧情与记忆',
    keywords: '自动登记 新登场 新地点 剧情进度 角色卡 自动建卡 地点 世界书条目',
    content:
      '模型正文里的三类标记会被自动识别并落库：' +
      '【新登场：姓名|定位|性格|口吻】自动建角色卡并挂进本场在场人物（已有的角色或面具不会重复登记）；' +
      '【新地点：名称|描述|氛围或线索】自动写入世界书条目；' +
      '【剧情进度：序号】给对应剧情阶段自动打卡。',
    tab: 'plot',
  },

  // ───────────── 媒体与语音 ─────────────
  {
    id: 'media',
    title: '生图接口与语音朗读（TTS / STT）',
    category: '媒体与语音',
    keywords: '生图 画画 语音 tts stt 音色 朗读 语速 供应商 openai 智谱 硅基流动',
    content:
      '「生图与语音」里配置生图、朗读、语音识别三个接口；Base URL 与 Key 留空时默认复用文本模型接口。' +
      '朗读供应商可选浏览器内置或 OpenAI 兼容接口，语速 0.5~1.8（默认 1）。' +
      '可开启「自动朗读」让每条回复念出来，也可让模型按角色卡推断音色与语速。' +
      '生图可选默认尺寸（方形 1024×1024 / 竖构图 832×1216 / 横构图 1216×832 / 小图 512×512）' +
      '与入库最长边（512 / 768 / 1024，默认 768，越小越省空间）。' +
      '统一画风前缀会拼在每条提示词最前面，保证整场画风一致，写英文对 SDXL 系更稳。',
    tab: 'media',
  },
  {
    id: 'media-director',
    title: '谁来写生图提示词（媒体导演）',
    category: '媒体与语音',
    keywords: '媒体导演 提示词 分镜 景别 特写 近景 中景 全景 空镜 音色 缓存 autoPrompt',
    content:
      '开启「让模型先读卡做分镜」后，媒体导演会先把角色卡与当前剧情发给文本模型，' +
      '自动判断景别构图（特写 / 近景 / 中景 / 全景 / 空镜）或推断音色质感、语速与演绎提示；' +
      '结果按「角色卡指纹 + 正文」缓存，模型未连接时自动退回关键词规则。' +
      '注意这个开关不是「自动生图」，它只决定提示词由谁写。',
    tab: 'media',
  },
  {
    id: 'text',
    title: '正文正则替换 / 显示清洗',
    category: '媒体与语音',
    keywords: '正则 清洗 替换 显示 规则 正文 隐藏 标签',
    content:
      '「正文显示」里的规则用于在显示前清洗模型正文，比如隐藏思考标签、替换固定说法。' +
      '每条规则包含名称、查找内容、替换内容、是否按正则处理、标志位与启用开关；' +
      '正则写错会在保存时被拦下并给出原因，不会让整条规则失效。',
    tab: 'text',
  },
  {
    id: 'extensions',
    title: '侧栏沙盒扩展面板（行囊 / 状态栏 / 插件）',
    category: '媒体与语音',
    keywords: '扩展 插件 沙盒 侧栏 背包 行囊 状态栏 extension iframe ext_ctx 回传 ai生成',
    content:
      '「外观与系统 → 扩展面板」管理侧栏沙盒扩展，支持导入单文件 HTML 或直接用 AI 生成行囊、状态栏、关系网等插件。' +
      '扩展跑在无同源沙盒 iframe 里，通过 window.Starlore Bridge v2 按权限通信，并可通过写入 ext_ctx:<名称> 把精简状态回传给主剧情提示词。',
    tab: 'extensions',
  },

  // ───────────── 界面与同步 ─────────────
  {
    id: 'enter-key',
    title: '回车键（Enter）发送 / 换行设置',
    category: '界面与同步',
    keywords: 'enter 回车 换行 发送 快捷键 输入 键盘',
    content:
      '「同步与关于」里可以切换回车键行为：发送（Enter 直接发，Shift+Enter 换行）或换行（Enter 换行，Shift+Enter 发送）。' +
      '写长段落时建议改成换行，避免误触发送。',
    tab: 'sync',
    anchor: 'enter-key',
  },
  {
    id: 'theme',
    title: '深色 / 浅色主题',
    category: '界面与同步',
    keywords: '主题 深色 浅色 暗色 亮色 夜间 白天 theme dark light 外观',
    content:
      '顶栏右侧的太阳 / 月亮按钮可切换深色与浅色主题，选择会被记住。' +
      '也可以直接跟 AI 管家说「把主题换成浅色」。',
  },
  {
    id: 'sync',
    title: '多端加密同步 / 导入导出全量备份',
    category: '界面与同步',
    keywords: '同步 加密 备份 导出 导入 二维码 局域网 短码 手机 电脑 迁移',
    content:
      '「同步与关于」提供三种跨设备方式：零配置局域网同步（本地运行 dev / preview 时内置密文中转，默认 24 小时过期）；' +
      '云端加密短码（整包 gzip 后做 ChaCha20-Poly1305 端到端加密，密钥只写在同步码里，中转端解不开，默认保留 7 天）；' +
      '离线压缩码（完全不经过任何服务器，适合纯文字迁移）。' +
      '导入时可选全量覆盖或智能合并（同存档冲突时保留较新一份，另一份存为同步副本），' +
      '并可勾选保留本机的接口与生图/语音设置。',
    tab: 'sync',
  },
  {
    id: 'agent-workbench',
    title: 'AI 管家工作台：改设置 + 直接创作',
    category: '界面与同步',
    keywords: 'ai 管家 工作台 手册 一句话 改设置 撤销 预览 ctrl k cmd k 快捷键 助手 能力 边界 能做什么',
    content:
      '点顶栏的「AI 管家 / 手册」按钮，或按 Ctrl+K（macOS 为 Cmd+K）唤起工作台。' +
      '它做两类事：**改设置**（温度、语速、主题等白名单字段，先给「原值 → 新值」预览，确认后应用，可一键撤销）' +
      '和**直接创作**（提示词预设、角色卡、玩家面具、整本世界书与词条、正文清洗规则）。' +
      '手册只是知识来源，不是能力上限：手册没写的创作需求，直接说「帮我做一套 XX 预设」即可，' +
      '它会产出可直接使用的完整内容，而不是让你自己填。' +
      '仍然不允许读写 API Key、接口地址、代理地址与模型名——这是安全红线，与创作能力无关。' +
      '创作需要模型生成内容，未配置接口时只能走离线规则，会明确提示你先把模型接上。',
  },
  {
    id: 'agent-workbench-create',
    title: '让工作台做一套预设 / 角色 / 世界书',
    category: '界面与同步',
    keywords: '做一套 预设 生成 创作 新建 角色卡 人设 面具 世界书 世界观 词条 规则 模板 配一套',
    content:
      '直接说清楚「要什么、给谁用、什么风格」即可，例如：' +
      '「做一套冷硬派侦探的写作预设」→ 产出风格约束、叙事视角、节奏篇幅、禁止事项，必要时带一条 @D 强化块；' +
      '「按这个设定写一张角色卡」→ 生成姓名、定位、性格、口吻、场景、开场白与对话示例；' +
      '「搭一个雾港的世界观，先给六个词条」→ 新建世界书并写好带触发关键词的条目，可选直接绑到当前存档。' +
      '一次可以同时要几样（一套预设 + 一张角色卡 + 一本世界书），工作台会在同一轮里全部给全。' +
      '生成内容会先列在变更预览里，勾选确认后才写入；写错了点「撤销上一次变更」，本次新建的角色/世界书会一并删掉。' +
      '单次规模有限（预设最多 6 块、世界书一次最多 12 条词条），要更多就再让它补一轮。',
  },
  {
    id: 'context-inspector',
    title: '本轮上下文透视',
    category: '界面与同步',
    keywords: '上下文 透视 检视 token 占比 命中 裁剪 预算 调试 排查',
    content:
      '聊天区顶部的「本轮上下文透视」会展示这一轮实际注入提示词的各部分占比' +
      '（系统指令 / 角色设定 / 世界书 / RAG 召回 / 长期摘要 / 对话历史），' +
      '并明确列出命中的世界书条目与因预算被裁掉的条目。' +
      '调世界书预算或排查「设定没生效」时先看这里。',
  },

  // ───────────── 排错 ─────────────
  {
    id: 'worldbook-not-triggered',
    title: '排错：世界书条目没触发',
    category: '排错',
    keywords: '世界书 没触发 不生效 关键词 命中 失效 设定 没反应 排查',
    content:
      '按顺序排查：① 条目是否启用；② 关键词是否真的出现在最近的消息里——' +
      '如果条目设了扫描深度，只看最近 N 条消息，开场提过的地名不会一直常驻；' +
      '③ 概率是否被设成了 0 或很低——概率用「最后一条消息 id + 条目 id」做稳定哈希，' +
      '同一条消息反复重生成结果不变，换一条消息才重新判定；' +
      '④ 关键词写成正则时是否匹配失败——正则写错会自动退回子串匹配，但语义可能和你想的不一样；' +
      '⑤ 是否被预算裁掉了——打开「本轮上下文透视」看被裁条目列表。',
    tab: 'worldbooks',
  },
  {
    id: 'worldbook-budget-cut',
    title: '排错：设定被预算裁掉',
    category: '排错',
    keywords: '预算 裁掉 截断 超限 世界书预算 字数 token 丢 设定 少了',
    content:
      '世界书预算（默认 3600 字）用完后，超额的条目会被静默跳过。' +
      '总纲最多占用预算的 60%（至少 800 字），剩下的留给按需触发的条目。' +
      '解决方式：调大「世界书字数预算」、把不重要的条目禁用或精简正文、' +
      '或用 order 把重要条目排到前面。' +
      '打开「本轮上下文透视」能看到具体哪几条被裁。',
    tab: 'api',
    anchor: 'api-generation',
  },
  {
    id: 'summary-truncated',
    title: '排错：剧情总结被截断 / 摘要没写完',
    category: '排错',
    keywords: '总结 摘要 截断 没写完 半句 五段 世界变化 长期记忆 自动总结 摘要长度',
    content:
      '摘要的输出预算会随旧摘要长度一起增长（2600–4096 token），' +
      '万一还是被模型长度上限掐断，会自动扩容重试一次；' +
      '仍然缺段时只补写缺的那几段（最多两轮），补不回来才丢掉残缺末段，不会把半句话写进长期记忆。' +
      '超长时按五段比例分配字数，五段标题永远齐全、总长稳定在设定上限附近，不会再出现这次砍这里、下次砍那里。' +
      '字数上限在「剧情记忆」里可调（1200–6000，默认 3000）：嫌记不住细节就调大，嫌费 Token 就调小。' +
      '如果反复出现：先看模型的单次输出上限（有的本地模型只有 2048）；' +
      '思考型模型的推理过程也占输出长度，可在「高级」里关闭思考；' +
      '也可以在「旁路模型」里把摘要任务交给上下文更大的模型。',
    tab: 'memory',
  },
  {
    id: 'reply-truncated',
    title: '排错：回复被截断 / 正文为空',
    category: '排错',
    keywords: '截断 断了 没说完 正文为空 空白 思考 推理 max_tokens 回复长度 不足',
    content:
      '回复被截断通常是回复长度上限（默认 1536）不够，调大即可；若因截断残留未闭合变量标签，系统会自动清理不外露。' +
      '上游返回彻底空包时会自动静默重试 1 次；若是思考型模型耗尽上限只输出了思考过程，会直接提示并建议调大上限或在「高级」里「关闭思考」。' +
      '本地服务还可以在「本地推理接入与调优」里参考更多调优项。',
    tab: 'api',
    anchor: 'api-generation',
  },
  {
    id: 'scene-preset',
    title: '一键套用场景 / 硬件预设（8G 显存 / 核显 / 云端省流 / 跑团）',
    category: '接口与模型',
    keywords: '预设 preset 一键 场景 硬件 显存 8g 核显 省流 云端 超时 coc dnd 跑团 采样 旁路',
    content:
      'AI 管家里展开「场景 / 硬件一键预设」，或从「接口与模型 → 场景与硬件一键预设」同款入口进入，五档可一键套用：' +
      '8G 显存均衡档（小模型也能稳）、核显防超时档（拉长预填充与首字超时）、云端省流档（压上下文与历史）、' +
      'CoC 调查跑团、DND 冒险跑团（自动开跑团模式并配好检定提示）。' +
      '预设只改采样、超时、旁路与上下文等参数，不动接口地址与密钥；套用后仍可手动微调，' +
      '想回到干净状态可再点一次同一档。',
    tab: 'api',
    anchor: 'api-generation',
  },
  {
    id: 'pack-linter-fix',
    title: '模组体检与一键修复',
    category: '界面与同步',
    keywords: '模组 体检 检查 linter 修复 正则 死词条 getvar 缺省值 dry-run 试跑 排错',
    content:
      'AI 管家「模组体检 & 试跑」标签页会静态检查当前角色卡 / 世界书 / 正文规则：' +
      '未启用正则的斜杠关键词、永远不可能命中的死词条（关键词不在任何设定里出现）、' +
      'getvar 没有缺省值导致状态栏显示空白、上下文预算明显超标等。' +
      '每条问题都标注了严重度与命中的具体条目；可修复的问题旁有「一键修复」，' +
      '先在差异预览里看清改动，确认后才写回存档。' +
      '下半部分的零成本 Dry-Run 试跑用模拟玩家输入走一遍匹配流程，不会再花钱调一次模型。',
  },
  {
    id: 'sample-packs',
    title: '内置示例包与 .starlorepack 一键直装',
    category: '角色与世界',
    keywords: '示例包 示例 模组包 starlorepack 直装 工坊 模板 二创 情绪差分 条件词条 状态栏',
    content:
      '「设置 → 角色与世界 → 登场角色 → 示例库 → 模组工坊（.starlorepack）」里内置两套 MIT 原创示例：' +
      '「雾港回声」带 V3 情绪差分头像、逻辑门条件词条与只读案件板状态栏；' +
      '「青锋客栈」带世界账本条件词条、变量对与跑团规则，可直接当二创模板改。' +
      '点「一键直装」会把角色、世界书、正文规则、扩展面板与跑团预设整包导入，' +
      '媒体按内容哈希去重，装的次数再多也不会把头像存成多份。' +
      '自建包可在角色卡编辑面板导出为 .starlorepack 分享给别人。',
    tab: 'characters',
    anchor: 'char-toolbar',
  },
  {
    id: 'media-opfs-sink',
    title: '大存档媒体外置（立绘差分 / BGM 存进 OPFS）',
    category: '界面与同步',
    keywords: '大存档 慢 卡 启动 冷启动 体积 立绘 差分 bgm 音频 opfs 媒体 外置 序列化 备份',
    content:
      'Web 端会把大体积媒体（情绪差分立绘、角色 / 世界观 BGM、消息配图）默认沉到浏览器的 OPFS 私有文件系统，' +
      '主存档里只留 media://sha256/<hash> 引用，因此长剧情存档不再几十 MB 地整包序列化，冷启动与同步都更快。' +
      '只有确认写进 OPFS 的内容才会被移除，OPFS 不可用（隐私模式、部分 WebView）时保持原样，不会丢图。' +
      '注意：清理浏览器站点数据会连媒体一起清掉，重要存档请用「设置 → 外观与系统 → 同步与关于 → 整包数据备份」导出 JSON（导出是完整内容）。',
    tab: 'sync',
  },
  {
    id: 'reply-suggest',
    title: '不知道怎么接话？让 AI 给三条候选',
    category: '剧情与记忆',
    keywords: '接话 卡壳 不知道说什么 候选 选项 提示 帮我想 三条 台词 行动',
    content:
      '每条 AI 回复下方都有一排小按钮，点「接话选项」（对话气泡加号图标），会按当前剧情给出三条玩家视角的候选（台词 / 动作）。' +
      '点一条只会填进输入框，可以改完再发，不会自动发送；不满意点「换一批」重新想。' +
      '没配接口或处于离线演示时会先给三条示例候选做参考，不会卡住不能点。',
    tab: 'text',
    anchor: 'action-bar',
  },
  {
    id: 'continue-writing',
    title: '继续写：从断点接着往下写',
    category: '剧情与记忆',
    keywords: '继续写 续写 接着写 播放按钮 截断 没说完 断点 重复 重写',
    content:
      '每条 AI 回复的操作条上都有一个「继续写」播放按钮，随时可以从这条回复的断点接着往下写，不用整段重新生成。' +
      '回复被长度上限截断时，气泡下方也会提示「回复被长度上限截断」，点同一个播放按钮即可续写。' +
      '续写只把断点前的内容交给模型当参照，不会重复已经写过的段落；想彻底换方向请用「重新生成」。',
    tab: 'text',
    anchor: 'action-bar',
  },
  {
    id: 'action-bar-custom',
    title: '自定义消息操作条（显隐 / 排序）',
    category: '界面与同步',
    keywords: '操作条 按钮 排序 顺序 显示 隐藏 自定义 编辑 复制 朗读 播放 设置',
    content:
      '「外观与系统 → 界面与正文 → 消息操作条」里，可以勾选每条 AI 回复下方显示哪些按钮，' +
      '并用 ↑ ↓ 调整左右顺序（继续写、接话选项、重新生成、朗读、配图、知情范围、编辑、复制、分叉、删除等）。' +
      '偏好随存档一起保存，导出 / 同步到其他设备也会带上；点「恢复默认」可回到初始顺序。',
    tab: 'text',
    anchor: 'action-bar',
  },
];

/** 手册检索结果：兼容 agentWorkbench 的 `ManualHit`，额外带分类与跳转信息 */
export interface ManualSearchResult {
  id: string;
  title: string;
  content: string;
  category: ManualCategory;
  score: number;
  tab?: SettingsTabId;
  anchor?: string;
}

interface IndexedSlice {
  slice: ManualSlice;
  tokens: string[];
}

let cachedIndex: IndexedSlice[] | null = null;

/**
 * 字段加权：标题重复 3 次、关键词重复 2 次、正文 1 次。
 * 重复 token 等价于提高该字段的词频，让标题命中稳定排在正文命中之前。
 */
function indexSlice(slice: ManualSlice): IndexedSlice {
  const tokens = [
    ...tokenize(slice.title),
    ...tokenize(slice.title),
    ...tokenize(slice.title),
    ...tokenize(slice.keywords),
    ...tokenize(slice.keywords),
    ...tokenize(slice.category),
    ...tokenize(slice.content),
  ];
  return { slice, tokens };
}

function getIndex(): IndexedSlice[] {
  if (!cachedIndex) {
    cachedIndex = MANUAL_SLICES.map(indexSlice);
  }
  return cachedIndex;
}

/**
 * 疑问词与客套词：手册检索里它们几乎没有区分度（「怎么」在少数切片里出现，IDF 反而很高），
 * 会把真正该召回的条目挤下去。这里只降权不删除，保证全是疑问词的查询仍有结果。
 */
const QUESTION_TOKENS = new Set([
  '怎么', '什么', '为什', '什么', '如何', '请问', '能否', '可以', '帮我', '一下',
  '哪里', '在哪', '哪个', '哪些', '是否', '怎么', '么是', '是什', '怎么办',
  '为什么', '怎样', '能不', '不能', '有没', '没有', '吗', '呢', '吧', '啊',
]);

/**
 * 检索手册：返回得分最高的 Top-K 条（默认 4，控制在 3~5 的 Token 预算内）。
 * 先走同义词归一化 + BM25，若零命中再启用轻量字符级模糊兜底，确保常见错别字也能召回。
 */
export function searchManual(query: string, topK = 4): ManualSearchResult[] {
  const raw = query.trim();
  if (!raw || topK <= 0) return [];
  const text = normalizeFuzzyQuery(raw);

  const queryWeights = buildWeightedQueryTokens(text);
  const index = getIndex();

  if (queryWeights.size > 0) {
    for (const token of queryWeights.keys()) {
      if (QUESTION_TOKENS.has(token)) queryWeights.set(token, 0.15);
    }

    const scores = scoreBm25(index, queryWeights);
    const hits: ManualSearchResult[] = [];
    index.forEach((item, i) => {
      const score = scores[i];
      if (score <= 0) return;
      hits.push({
        id: item.slice.id,
        title: item.slice.title,
        content: item.slice.content,
        category: item.slice.category,
        score,
        tab: item.slice.tab,
        anchor: item.slice.anchor,
      });
    });

    if (hits.length > 0) {
      const topScore = Math.max(...hits.map((h) => h.score));
      // 若仅命中低权疑问词（如「怎么/什么」），再补跑一次字符级模糊兜底以免错过错字词条
      if (topScore >= 0.8) {
        hits.sort((a, b) => b.score - a.score);
        return hits.slice(0, topK);
      }
      for (const item of index) {
        const fScore = Math.max(
          fuzzyCharScore(text, item.slice.title) * 2,
          fuzzyCharScore(text, item.slice.keywords) * 1.3
        );
        if (fScore <= 0) continue;
        const existing = hits.find((h) => h.id === item.slice.id);
        if (existing) {
          existing.score += fScore;
        } else {
          hits.push({
            id: item.slice.id,
            title: item.slice.title,
            content: item.slice.content,
            category: item.slice.category,
            score: fScore,
            tab: item.slice.tab,
            anchor: item.slice.anchor,
          });
        }
      }
      hits.sort((a, b) => b.score - a.score);
      return hits.slice(0, topK);
    }
  }

  // 兜底：BM25 零命中（例如 1~2 字错别字）时按标题/关键词做字符级模糊打分
  const fuzzyHits: ManualSearchResult[] = [];
  for (const item of index) {
    const titleScore = fuzzyCharScore(text, item.slice.title) * 2;
    const kwScore = fuzzyCharScore(text, item.slice.keywords) * 1.3;
    const score = Math.max(titleScore, kwScore);
    if (score <= 0) continue;
    fuzzyHits.push({
      id: item.slice.id,
      title: item.slice.title,
      content: item.slice.content,
      category: item.slice.category,
      score,
      tab: item.slice.tab,
      anchor: item.slice.anchor,
    });
  }

  fuzzyHits.sort((a, b) => b.score - a.score);
  return fuzzyHits.slice(0, topK);
}

/** 按 id 取单条手册，用于界面展示引用来源 */
export function getManualSlice(id: string): ManualSlice | undefined {
  return MANUAL_SLICES.find((s) => s.id === id);
}

/** 全部手册分类，供界面分组浏览 */
export function listManualCategories(): ManualCategory[] {
  return ['角色与世界', '接口与模型', '剧情与记忆', '媒体与语音', '界面与同步', '排错'];
}
