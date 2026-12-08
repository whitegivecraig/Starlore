/**
 * AI 自动判断发言人时，模型在正文首行输出【发言人：姓名】。
 * 流式过程中这个标记是一个字一个字来的，展示层要兜住，不能闪出来。
 */

const MARKER_RE = /^[ \t\n\r]*[【[]\s*发言人\s*[:：]\s*([^】\]\n]+)[】\]]\s*/;

/**
 * 历史里 assistant 消息用 `[疤脸领队发言]` 标记发言人，模型会学着照抄这个格式，
 * 在新回复开头也写 `[疤脸领队发言]`。程序必须认它：既能提取发言人，又能从正文剥掉。
 * 只在正文最开头匹配，且「发言」必须紧贴右括号，避免误伤 `[动作]` 之类的舞台提示。
 */
const SPEAKER_TAG_RE = /^[ \t\n\r]*[【[]\s*([^】\]\n]{1,12}?)\s*发言\s*[】\]]\s*/;

/**
 * 正文中途也会出现发言切换标记（模型在一条回复里演多人，如疤脸领队讲一半切到「[小鬼发言]」）。
 * 程序只支持整条消息一个发言人，这些中途标记不参与发言人判定，但必须从正文里剥掉，
 * 否则会像 `[小鬼发言] 小男孩被吓坏了` 这样泄漏在气泡里。
 * 全局匹配，仍要求「发言」紧贴右括号，避免误伤 `[动作]` 舞台提示。
 */
const SPEAKER_TAG_ANYWHERE_RE = /[ \t]*[【[]\s*[^】\]\n]{1,12}?\s*发言\s*[】\]][ \t]*/g;

/** 模型偶尔会把元信息写成正文前缀，这些都不该出现在气泡里 */
const META_PREFIX_RE = /^\s*(?:AI\s*判断|AI判断|发言人)\s*[:：]\s*/i;

/** 流式时还没拼完的元信息前缀，整段先藏住，别闪半个「AI 判」出来 */
const PARTIAL_META_RE = /^(?:A|AI|AI\s|AI\s*判|AI\s*判断?|发|发\s*言|发\s*言\s*人)\s*$/i;

/**
 * 剥掉正文开头与发言人同名的「名字：」前缀。
 * 历史里 assistant 消息带 `名字：正文` 格式，模型会学着在新回复开头也写一遍，
 * 例如「阿澈：阿澈愣住了……」——首个「阿澈：」是冗余的说话人标签，不能留在气泡里。
 */
function stripDuplicateNamePrefix(text: string, name: string | null): string {
  if (!name) return text;
  const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`^\\s*${escaped}\\s*[:：]\\s*`), '');
}

/** 剥掉正文里所有中途出现的发言切换标记（开头那个由调用方处理） */
function stripInlineSpeakerTags(text: string): string {
  return text
    .replace(SPEAKER_TAG_ANYWHERE_RE, (m) => (m.includes('\n') ? '\n' : ''))
    .replace(/^\s*\n/, '');
}

/** 完整解析：拿到发言人名字，并把标记从正文里剥掉 */
export function parseSpeakerMarker(text: string): { name: string | null; clean: string } {
  const match = MARKER_RE.exec(text);
  if (match) {
    const name = match[1].trim();
    return {
      name,
      clean: stripInlineSpeakerTags(stripDuplicateNamePrefix(text.slice(match[0].length), name)),
    };
  }
  // 模型照抄历史格式写出的 [疤脸领队发言] / 【旅人发言】
  const tag = SPEAKER_TAG_RE.exec(text);
  if (tag) {
    const name = tag[1].trim();
    return {
      name,
      clean: stripInlineSpeakerTags(stripDuplicateNamePrefix(text.slice(tag[0].length), name)),
    };
  }
  return { name: null, clean: stripInlineSpeakerTags(text.replace(META_PREFIX_RE, '')) };
}

/**
 * 流式版解析：
 * - 标记已闭合 → 正常提取
 * - 标记还没闭合（只来了「【发…」）→ 暂时隐藏整段，避免半成品标记闪进气泡
 * - 正文已经出来但没标记 → 原样显示
 */
export function stripSpeakerMarker(
  text: string,
  isFinal: boolean
): { name: string | null; clean: string } {
  const parsed = parseSpeakerMarker(text);
  if (parsed.name) return parsed;
  if (isFinal) return { name: null, clean: text };

  const head = text.trimStart();
  if (
    ((head.startsWith('【') || head.startsWith('[')) &&
      !head.includes('】') &&
      !head.includes(']')) ||
    PARTIAL_META_RE.test(head)
  ) {
    return { name: null, clean: '' };
  }
  // 正文中途刚开始写发言标记（有未闭合的 [XXX发…），先藏住从那个括号起的尾部，避免闪字
  const lastOpen = Math.max(parsed.clean.lastIndexOf('['), parsed.clean.lastIndexOf('【'));
  const lastClose = Math.max(parsed.clean.lastIndexOf(']'), parsed.clean.lastIndexOf('】'));
  if (lastOpen > lastClose) {
    return { name: null, clean: parsed.clean.slice(0, lastOpen) };
  }
  return { name: null, clean: parsed.clean };
}

/**
 * 模型漏写【发言人：X】时的兜底：从正文推断发言人。
 *
 * 典型场景：模型把回复写成第三人称旁白（「对于阿澈来说……他的神经末梢都在战栗……他在寻找……」），
 * 它没把自己当成「某个人在说话」，于是没输出标记。此时若直接回退到主角，气泡会错标成主角。
 *
 * 策略（保守，宁可不判也不误判）：
 * - 只看正文前 `window` 字，避免整段堆词造成误命中；
 * - 候选里排除「正在和你对话的人」（用户当前身份对应的名字由调用方传入 exclude）；
 * - 某个候选名在前段出现 ≥2 次，且周围有第三人称描写信号（他/她 + 内心/动作动词），才判定；
 * - 主角名默认不作为推断目标（没标记时仍回退主角），除非它也被明显第三人称描写且 exclude 之外没有别人。
 *
 * 返回 null 表示无法可靠判断，调用方保持默认（主角）。
 */
export function inferSpeakerFromBody(
  body: string,
  candidates: string[],
  opts?: { exclude?: string[]; window?: number }
): string | null {
  if (!body || candidates.length === 0) return null;
  const window = opts?.window ?? 160;
  const head = body.replace(/^\s*【[^】]*】\s*/, '').slice(0, window);
  const excludes = new Set((opts?.exclude ?? []).map((s) => s.trim().toLowerCase()));
  // 第三人称描写信号：代词「他/她」或典型的心理/动作描写词
  const thirdPerson = /他|她|它的|脸上|眼神|心里|手中|声音|沉默|颤抖|皱|抬起|看向|仿佛|似乎|自己|眉|目光|嘴角/.test(
    head
  );
  if (!thirdPerson) return null;

  const scored = candidates
    .map((raw) => {
      const name = raw.trim();
      if (!name || excludes.has(name.toLowerCase())) return { name, score: 0 };
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const nameRe = new RegExp(escaped, 'g');
      const hits = (head.match(nameRe) ?? []).length;
      if (hits === 0) return { name, score: 0 };
      // 信号1：明确「对于X来说 / 对X而言 / X听到 / X看着」等以 X 为主语的描写
      const subjectRe = new RegExp(
        `(?:对于|对|关于|说到|提到|看着|听到|望着)${escaped}|${escaped}(?:听到|看着|望|沉默|抬起|皱|心里|脸上|眼神|微微|似乎|仿佛|感到|意识到)`
      );
      const isSubject = subjectRe.test(head);
      // 信号2：名字重复出现（≥2 次）本身也是强信号
      const repeated = hits >= 2;
      const score = (isSubject ? 2 : 0) + (repeated ? 2 : 0) + Math.min(hits, 3);
      return { name, score };
    })
    .filter((x) => x.score >= 2)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return null;
  // 只有唯一领先者才判定，并列时不动，避免误标
  if (scored.length > 1 && scored[0].score === scored[1].score) return null;
  return scored[0].name;
}
