import type { VariableMap } from './macroEngine';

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

const DEFAULT_SCORE = 30;
const DEFAULT_MOOD = '平静';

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
  name: string
): CharacterAffectionStatus {
  const vars = variables ?? {};
  const key = affectionVarKey(name);
  const rawScore =
    vars[key] ?? vars[`${name.trim()}_好感度`] ?? vars['好感'] ?? vars['好感度'];
  const parsed =
    typeof rawScore === 'number'
      ? rawScore
      : typeof rawScore === 'string' && rawScore.trim() !== ''
        ? Number(rawScore)
        : DEFAULT_SCORE;
  const score = clampAffection(Number.isFinite(parsed) ? parsed : DEFAULT_SCORE);

  const rawMood = vars[moodVarKey(name)] ?? vars['心情'];
  const mood =
    typeof rawMood === 'string' && rawMood.trim() ? rawMood.trim().slice(0, 16) : DEFAULT_MOOD;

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
  variables?: VariableMap;
}): string {
  const names = Array.from(
    new Set([params.charName, ...(params.castNames ?? [])].map((n) => n.trim()).filter(Boolean))
  ).slice(0, 5);
  if (names.length === 0) return '';

  const statusLines = names.map((n) => {
    const st = readCharacterAffection(params.variables, n);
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
