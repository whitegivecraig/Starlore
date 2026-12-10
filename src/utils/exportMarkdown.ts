import type { Character, ChatSession, UserPersona } from '../types/index.ts';

/** 把一条存档导出成可读的 Markdown：方便备份、分享和二次加工 */
export function sessionToMarkdown(params: {
  session: ChatSession;
  character: Character;
  personas: UserPersona[];
  cast?: Character[];
  /** 当前存档的最新长期摘要，导出成一行元信息 */
  summary?: string;
}): string {
  const { session, character, personas, cast = [], summary } = params;
  const lines: string[] = [];

  lines.push(`# ${session.title}`);
  lines.push('');
  lines.push(`- 角色：${character.name}${character.tagline ? `（${character.tagline}）` : ''}`);
  if (cast.length > 0) {
    lines.push(`- 剧情登场：${cast.map((c) => c.name).join('、')}`);
  }
  lines.push(`- 消息数：${session.messages.length}`);
  lines.push(`- 最后更新：${new Date(session.updatedAt).toLocaleString()}`);
  if (summary?.trim()) {
    lines.push(`- 长期摘要：${summary.replace(/\s+/g, ' ')}`);
  }
  if (session.plot?.enabled) {
    const plan = session.plot;
    if (plan.premise.trim()) lines.push(`- 剧情走向：${plan.premise.replace(/\s+/g, ' ')}`);
    if (plan.rules.trim()) {
      lines.push(`- 玩法规则：${plan.rules.replace(/\s+/g, ' | ')}`);
    }
    if (plan.goals.length > 0) {
      lines.push(
        `- 阶段目标：${plan.goals.map((g) => `${g.done ? '[x]' : '[ ]'} ${g.text}`).join(' / ')}`
      );
    }
  }
  lines.push('');
  lines.push('---');
  lines.push('');

  for (const m of session.messages) {
    if (m.role === 'user') {
      const who =
        m.personaName || personas.find((p) => p.id === m.personaId)?.name || '我';
      lines.push(`**${who}**`);
    } else {
      lines.push(`**${character.name}**`);
    }
    lines.push('');
    lines.push(m.content.trim());
    lines.push('');
  }

  return lines.join('\n');
}

/** 去掉文件名里不能用的字符，并限制长度 */
export function safeFileName(name: string): string {
  return (name || 'chat').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
}

export function downloadTextFile(
  filename: string,
  content: string,
  mime = 'text/markdown;charset=utf-8'
): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
