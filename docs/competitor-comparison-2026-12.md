# 星语剧场 Starlore × 十个高星酒馆竞品 · 优劣对比

> 数据口径：竞品为 GitHub 高星、可自建的「酒馆类 / 角色扮演聊天前端」及相邻基础设施；Star 数与 License 为 2026-12-17 的 shields.io / GitHub 公开快照。我方基线为 Starlore **v0.6.3（2026-12-16，MIT）**。功能描述取自各官方 README / 文档，未做逐项同环境实测；表中「未证实」表示找不到一手公开证据，不代表功能不存在。

## 一、十强总表

| # | 竞品 | Stars | License | 交付形态 | 长期记忆 / 世界书 | 本地推理 | 移动原生 | 加密同步 |
|---|---|---|---|---|---|---|---|---|
| 1 | [oobabooga/textgen](https://github.com/oobabooga/textgen)（原 text-generation-webui） | ~48k | AGPL-3.0 | Win/Linux/macOS 便携版 + Web + Docker | 聊天历史 / Jinja 模板，无角色摘要引擎；无 Lorebook | 强：GGUF / llama.cpp / EXL3 / TRT 等一体化 | 无 | 无 |
| 2 | [SillyTavern](https://github.com/SillyTavern/SillyTavern) | ~37k | AGPL-3.0 | Web（浏览器） | 内置聊天摘要 + 向量存储（自配嵌入）；World Info / Lorebook | 无（接外部后端） | 无官方 App（移动网页） | 无内建，靠导入导出与第三方 |
| 3 | [LostRuins/koboldcpp](https://github.com/LostRuins/koboldcpp) | ~13k | AGPL-3.0 | Win/Linux/macOS 单文件（Android 仅 Termux 源码编译） | KoboldAI Lite 内建 memory + 作者注记；world info | 强：GGUF 本地推理引擎 | 无 | 无 |
| 4 | [Darkatse/TauriTavern](https://github.com/Darkatse/TauriTavern) | ~2.7k | AGPL-3.0 | Tauri 桌面：Win/macOS/Linux | 宣称沿用 SillyTavern 设计，需实测；宣称兼容 ST | 无（前端） | 无 | 未证实 |
| 5 | [kwaroran/RisuAI](https://github.com/kwaroran/Risuai) | ~1.9k | GPL-3.0 | Web + Tauri 桌面 | HypaMemoryV2/V3 + SupaMemory；Lorebook | 无（接 Ollama / Ooba 等） | 未证实（官方称移动友好网页） | RisuRealm 自家云；加密未证实 |
| 6 | [agnaistic/agnai](https://github.com/agnaistic/agnai) | ~800 | AGPL-3.0 | Web / npm / Docker 自托管 | 可选长期记忆 pipeline + 记忆 / 传说书 | 无（接 Kobold / Horde / OpenAI 等） | 无 | 多用户 / 多租户；无端到端加密 |
| 7 | [steve02081504/fount](https://github.com/steve02081504/fount) | ~700 | GitHub 标记不可识别 | Win/macOS/Linux/**Android** | worlds / personas / shells 模块化；专项摘要机制未证实；worlds 可改历史 | 无（接任意 API） | 有 | LAN P2P 加密 + 蓝牙 + Nostr |
| 8 | [PocketRisu](https://github.com/PocketRisu/PocketRisu) | ~477 | GPL-3.0 | 自托管 Web（PC/平板/手机浏览器） | HypaMemoryV3 + Lorebook | 无（接 Ollama 等） | 无（响应式网页） | 单 SQLite；Quick Tunnel / Tailscale；无 E2E 证实 |
| 9 | [enclavum/otaku](https://github.com/enclavum/otaku) | ~182 | AGPL-3.0 | Win/macOS/Linux + Web + 终端 TUI | 场景级 / 全局两级摘要 + 角色视角长期记忆；无 Lorebook | 有（自动发现本地后端） | 无（移动优化网页） | 本地 SQLite + 可选静态加密 / HTTPS |
| 10 | [TavernAI 2](https://github.com/TavernAI/TavernAI) | ~133 | 未指定（仓库无 LICENSE） | Windows / Linux 便携 zip / tar | Prompt Manager 结构化提示 + 场景状态 + MultiChat 时间线；无传统 Lorebook | 强：内建 GGUF（CPU/CUDA/Vulkan） | 无 | 本地优先、无遥测；无同步 |

## 二、逐个看：它赢我们什么，我们赢回什么

**1. oobabooga/textgen（约 48k★）——最强势的相邻巨头，但不是酒馆专精。**
它赢在本地推理一体化：从量化、加载到推理全部收进一个便携程序，工程深度和模型侧能力远超我们；Star 数也是全表最高。我们赢在角色扮演本体：它有角色预设却没有 Lorebook / 角色卡 / 长期摘要引擎，长线叙事要靠模板硬撑；也没有移动端原生与加密同步。启示：不要与其拼推理引擎，继续用「LM Studio / Ollama 直连、$0 接口费」的站位，把推理交给专业工具，把体验留给自己。

**2. SillyTavern（约 37k★）——事实标准，也是我们最大的生态压力源。**
它赢在生态：V1/V2/V3 角色卡、World Info、STscript、数百扩展与主题，是酒馆代名词，迭代也勤。我们赢在三件它默认不做的事：长线不崩是内建默认值（五段摘要、事实账本、召回链路），手机是原生 APK 而非「连电脑/VPS」，以及 ChaCha20 加密短码 + 局域网同步带来的数据自持。同时 MIT 对 AGPL 是明确的二次分发优势。启示：正面拼插件数量不现实，继续用「兼容导入」借它的生态，用「开箱即玩 + 第 200 轮不崩」守住体验差。

**3. LostRuins/koboldcpp（约 13k★）——单文件本地推理的标杆。**
它赢在安装门槛与推理自由度：一个 exe 就能跑 GGUF，还支持文生图/语音等多模态；对我们「技术型老玩家」吸引力很大。我们赢在产品完整度：角色卡 / 世界书 / 情绪差分舞台 / 群聊房间 / 移动端 / 加密同步，是一个完整的剧场产品，而不是一个推理壳；它的记忆与世界书只是 Lite 级，移动端只能 Termux 编译。启示：本地推理用户是高价值种子人群，值得给他们更顺手的「一键直连 + 预设采样风格」，但不替他们重写推理栈。

**4. Darkatse/TauriTavern（约 2.7k★）——最直接的「换壳挑战者」。**
它把经典 SillyTavern 用 Tauri/Rust 重写为原生桌面应用，迭代活跃，天然贴合 Windows 用户的安装习惯，是我们桌面端必须盯住的对手。目前其记忆与世界书能力仍是「宣称兼容、待实测」，且没有 Android/iOS，也没有同步与加密。启示：桌面体验要持续打磨到「比 ST 系封装更轻更快」，把包体预算门禁和启动性能做成可量化卖点。

**5. kwaroran/RisuAI（约 1.9k★）——记忆系统的最强同类之一。**
它的 HypaMemoryV2/V3 + SupaMemory 是成熟的长记忆方案，桌面客户端 + 群聊 + 模块/正则生态也很完整。我们赢在开放标准（ST V1/V2/V3 卡互通）、中文与超大世界书工程、原生 Android，以及不绑定自家云的加密同步；它则受限于 .charx/.risum 私有卡格式倾向与 RisuRealm 云同步，Android 原生也未证实。启示：记忆赛道已有强对手，我们的差异化必须落在「结构化事实账本 + 可验证压测证据 + 开放卡标准」的组合上。

**6. agnaistic/agnai（约 800★）——多用户规模化的另一条路线。**
它面向「平台/多人服务」设计：多用户、多机器人、MongoDB，集成 AI Horde 与大量服务，适合做公开社区站。我们赢在本地优先与个人隐私：单人不依赖服务器，数据在本机，手机端原生；它没有原生桌面/移动 App，长期记忆依赖可选 pipeline，界面也更朴素。启示：不做多租户大屏，但要把「单人本地 + 邀请制多人房间」的中间地带做稳，这是它和我们都没完全吃下的位置。

**7. steve02081504/fount（约 700★）——理念最接近的「极客同行」。**
它的 worlds/personas/shells 模块化、代码即逻辑，且有 LAN P2P 加密、蓝牙、Nostr 跨设备同步和 Android 端——在「加密同步 + 移动」这条线上与我们高度同频。它的代价是学习曲线陡（要写代码）、维护节奏放缓（2026-10 起）、许可证不可识别。启示：这是我们最该互相观摩的对象；它证明「P2P 加密同步」有人愿意用，也提醒我们许可证清晰（MIT）本身就是竞争力。

**8. PocketRisu（约 477★）——RisuAI 的自托管移动化分支。**
它把 RisuAI 的数据整体搬到自托管 Web，SQLite 单库、Quick Tunnel/Tailscale 远程访问，手机浏览器可用，迁移 RisuAI 资产最省事。我们赢在原生体验与加密：它是响应式网页，无端到端加密证实，也不是原生桌面；而我们有签名 APK、安全区适配、加密短码与离线压缩码。启示：RisuAI 用户是潜在迁移人群，值得提供「.charx / Risu 数据导入」的低摩擦路径（若尚未支持，可作为生态兼容储备）。

**9. enclavum/otaku（约 182★）——小而美的双界面派。**
一条命令安装、Web + 终端 TUI 双界面，场景级/全局两级摘要与角色视角记忆颇有想法，还提供可选静态加密与 HTTPS。短板是无 Lorebook、无插件市场、无原生移动，社区规模小。我们赢在世界书工程与移动端，也赢在中文场景；它提醒我们「终端/极简安装」是有人群的。启示：保留 Web 静态包与绿色单文件版的低门槛优势，终端形态可作为长尾观察项，不必现在做。

**10. TavernAI 2（约 133★）——提示词工程最锋利的利基选手。**
Prompt Manager 的文件夹/激活规则/节点编排、内置 GGUF 推理与 AI 游戏引擎，让它在一小部分硬核用户中口碑很好。但它 Star 少、无 LICENSE 文件、无移动端、无同步加密、无传统 Lorebook，基本是本地单机软件。启示：提示词编排颗粒度是它明确强于我们的地方，建议在「采样风格预设 / 世界书竞价 / 上下文透视」方向继续细化，而不是照搬它的树状系统。

## 三、商业闭源平台参照（不计入十个名额）

不作为同一口径竞品，但三条情报值得吸收：其一，Character.AI 于 2026-10 申请 Chapter 11，破产后账户数据险被拍卖——这反向印证了「数据自持」的价值；其二，Chub 作为角色卡枢纽证明开放卡生态是行业基础设施，我们兼容 ST 卡的方向正确；其三，Tipsy Chat 以「按记忆容量计费的长剧情」做到约 1700 万美元 MRR 且盈利，说明长线记忆本身可以成为付费点。同时要警惕 Character.AI 免费无限聊导致的成本失控，以及擦边内容引发的监管风险。

## 四、结论：可守、可攻、该补

**可守（对手普遍缺位）：** 「原生 Android + 内建长期记忆 + 超大世界书工程 + 加密短码/局域网同步 + MIT」这一组合，在十个高星开源竞品中没有同款。Fount 有加密同步但学习曲线陡；RisuAI 有强记忆但卡格式私有、无原生移动；Otaku 有两级摘要但无 Lorebook；SillyTavern 有最大生态但三端与加密都要用户自己搭。

**可攻（对手强、我们弱）：** 插件/扩展生态与提示词编排颗粒度，SillyTavern 与 TavernAI 2 明显领先；本地推理一体化，textgen 与 KoboldCpp 明显领先；多用户服务端，Agnai 明显领先。建议策略是「兼容而非对标」：继续做 ST 卡/正则/预设导入，把推理外置给 LM Studio/Ollama，把提示词面板做深一档即可。

**该补（诚实短板）：** iOS / 鸿蒙尚未落地；V3 扩展字段（assets 多资产差分、group_only_greetings）未完善；持久化层仍有 50 处直接 localStorage 调用，减层评估已列入 Roadmap；社区规模与真实世界长尾验证不足，建议把「万轮压测、探针报告、E2E 门禁」这类工程证据做成对外传播的固定栏目，把可信度变成获客资产。

## 五、主要来源

竞品仓库与快照（2026-12-17）：[textgen](https://github.com/oobabooga/textgen) · [SillyTavern](https://github.com/SillyTavern/SillyTavern) · [KoboldCpp](https://github.com/LostRuins/koboldcpp) · [TauriTavern](https://github.com/Darkatse/TauriTavern) · [RisuAI](https://github.com/kwaroran/Risuai) · [Agnai](https://github.com/agnaistic/agnai) · [Fount](https://github.com/steve02081504/fount) · [PocketRisu](https://github.com/PocketRisu/PocketRisu) · [Otaku](https://github.com/enclavum/otaku) · [TavernAI 2](https://github.com/TavernAI/TavernAI)；Star / License 数值经 shields.io 徽标 JSON 交叉校验。商业平台情报来源包括[雷锋网：Character.AI 拍卖](https://www.leiphone.com/category/yanxishe/d0yVULkXQiJP3A2N.html)、[Trustpilot：Nomi 评分](https://www.trustpilot.com/review/nomi.ai)、[人人都是产品经理：Tipsy Chat 变现拆解](https://www.woshipm.com/?p=6507050)等公开报道。
