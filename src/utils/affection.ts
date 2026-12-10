import type { VariableMap } from './macroEngine.ts';

export interface AffectionTier {
  label: string;
  tone: 'danger' | 'warn' | 'neutral' | 'success';
  barClass: string;
}

export interface CharacterAffectionStatus {
  name: string;
  score: number;
  mood: string;
  tier: AffectionTier;
}

export interface AffectionCharacterSeed {
  name?: string;
  relationships?: string;
  tagline?: string;
  personality?: string;
  scenario?: string;
  firstMessage?: string;
  initialAffection?: number;
  initialMood?: string;
}

const DEFAULT_SCORE = 30;
const DEFAULT_MOOD = '平静';

const AFFECTION_PRESETS: Array<{ pattern: RegExp; score: number; mood: string }> = [
  {
    pattern: /世仇|死敌|宿敌|血海深仇|仇敌|不共戴天|杀父|灭门|生死大敌/,
    score: 5,
    mood: '敌视',
  },
  {
    pattern: /敌对|仇恨|厌恶|痛恨|反感|敌意|冷眼相待|针锋相对|戒备森严/,
    score: 12,
    mood: '戒备',
  },
  {
    pattern: /恋人|情侣|爱人|夫妻|未婚夫|未婚妻|挚爱|倾心|深爱|相恋/,
    score: 82,
    mood: '温柔',
  },
  {
    pattern: /青梅竹马|挚友|死党|闺蜜|心腹|相依为命|暗恋|心仪/,
    score: 65,
    mood: '亲近',
  },
  {
    pattern: /旧识|老友|朋友|同伴|搭档|同窗|同事|同门|熟人|信赖/,
    score: 50,
    mood: '温和',
  },
  {
    pattern: /素不相识|初见|陌生|互不相识|防备|警惕|冷淡/,
    score: 25,
    mood: '警惕',
  },
];

export function inferInitialAffection(
  seed?: AffectionCharacterSeed
): { score: number; mood: string } {
  const customMood = seed?.initialMood?.trim().slice(0, 16);
  if (typeof seed?.initialAffection === 'number' && Number.isFinite(seed.initialAffection)) {
    const score = clampAffection(seed.initialAffection);
    const mood =
      customMood ||
      (score < 20 ? '戒备' : score < 40 ? '平静' : score < 60 ? '温和' : '亲近');
    return { score, mood };
  }

  const primaryText = seed?.relationships?.trim() || '';
  const fallbackText = [seed?.tagline, seed?.personality, seed?.scenario, seed?.firstMessage]
    .filter(Boolean)
    .join('\n');

  for (const text of [primaryText, fallbackText]) {
    if (!text) continue;
    for (const preset of AFFECTION_PRESETS) {
      if (preset.pattern.test(text)) {
        return { score: preset.score, mood: customMood || preset.mood };
      }
    }
  }

  return { score: DEFAULT_SCORE, mood: customMood || DEFAULT_MOOD };
}

export function clampAffection(val: number): number {
  if (!Number.isFinite(val)) return DEFAULT_SCORE;
  return Math.max(0, Math.min(100, Math.round(val)));
}

export function affectionTier(score: number): AffectionTier {
  const s = clampAffection(score);
  if (s < 20) return { label: '戒备疏离', tone: 'danger', barClass: 'bg-danger' };
  if (s < 40) return { label: '礼貌试探', tone: 'warn', barClass: 'bg-warn' };
  if (s < 60) return { label: '熟悉信任', tone: 'neutral', barClass: 'bg-accent' };
  if (s < 80) return { label: '亲近信赖', tone: 'success', barClass: 'bg-success' };
  return { label: '倾心深信', tone: 'success', barClass: 'bg-success' };
}

export function affectionVarKey(name: string): string {
  return `${name.trim()}_好感`;
}

export function moodVarKey(name: string): string {
  return `${name.trim()}_心情`;
}

export function readCharacterAffection(
  variables: VariableMap | undefined,
  name: string,
  seed?: AffectionCharacterSeed
): CharacterAffectionStatus {
  const initial = inferInitialAffection(seed);
  const vars = variables ?? {};
  const key = affectionVarKey(name);
  const rawScore =
    vars[key] ?? vars[`${name.trim()}_好感度`] ?? vars['好感'] ?? vars['好感度'];
  const parsed =
    typeof rawScore === 'number'
      ? rawScore
      : typeof rawScore === 'string' && rawScore.trim() !== ''
        ? Number(rawScore)
        : initial.score;
  const score = clampAffection(Number.isFinite(parsed) ? parsed : initial.score);

  const rawMood = vars[moodVarKey(name)] ?? vars['心情'];
  const mood =
    typeof rawMood === 'string' && rawMood.trim() ? rawMood.trim().slice(0, 16) : initial.mood;

  return {
    name,
    score,
    mood,
    tier: affectionTier(score),
  };
}

/** 过滤掉内置的「xxx_好感 / xxx_心情」，返回其余自定义 MVU 变量 */
export function readCustomVariables(
  variables: VariableMap | undefined
): Array<{ key: string; value: string | number }> {
  if (!variables) return [];
  return Object.entries(variables)
    .filter(([k]) => !/_(好感|好感度|心情)$/.test(k) && k !== '好感' && k !== '好感度' && k !== '心情')
    .map(([key, value]) => ({ key, value }));
}

export function buildAffectionPrompt(params: {
  charName: string;
  castNames?: string[];
  characters?: AffectionCharacterSeed[];
  variables?: VariableMap;
}): string {
  const names = Array.from(
    new Set([params.charName, ...(params.castNames ?? [])].map((n) => n.trim()).filter(Boolean))
  ).slice(0, 5);
  if (names.length === 0) return '';

  const seedMap = new Map<string, AffectionCharacterSeed>();
  for (const c of params.characters ?? []) {
    const cname = c.name?.trim();
    if (cname && !seedMap.has(cname)) seedMap.set(cname, c);
  }

  const statusLines = names.map((n, idx) => {
    const seed = seedMap.get(n) ?? (idx === 0 ? params.characters?.[0] : undefined);
    const st = readCharacterAffection(params.variables, n, seed);
    return `- ${n}：好感 ${st.score}/100（${st.tier.label}），当前心情「${st.mood}」`;
  });

  return (
    `【好感度与情绪追踪（内部状态，由程序展示）】\n` +
    statusLines.join('\n') +
    `\n若本轮对话真实推动了角色对 {{user}} 的好感或情绪变化，请在整段回复最末尾另起一行输出变量更新标记（正文里绝不要提数字或标记）：\n` +
    `<UpdateVariable>\n` +
    `_.add('${params.charName}_好感', 2)\n` +
    `_.set('${params.charName}_心情', '微动')\n` +
    `</UpdateVariable>\n` +
    `约定：单轮好感增减控制在 -5 到 +5 之间；若无明显波动可只更新心情或不输出。`
  );
}
