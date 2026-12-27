import type { ExtensionPermission } from '../types/index.ts';
import { PERMISSION_LABELS } from './extensionRegistry.ts';
import { lintModPack, type LintIssue } from './packLinter.ts';
import type { StarlorePack } from './starlorePack.ts';

/**
 * 导入预检：把一整个 StarlorePack 逐部件交给 packLinter，汇总成「风险 / 告警」摘要。
 * 纯函数、不改动模组包；导入弹窗在用户点「确认导入」前展示结果。
 */

export interface ExtensionPermissionNotice {
  id: string;
  name: string;
  permissions: ExtensionPermission[];
  /** 展示用：权限中文名；写类权限会带「（可写入）」 */
  labels: string[];
  /** 含写变量 / 发送旁白指令等会改动存档的权限 */
  risky: boolean;
}

export interface PackPrecheckResult {
  issues: LintIssue[];
  errors: number;
  warns: number;
  infos: number;
  extensionNotices: ExtensionPermissionNotice[];
}

const RISKY: ExtensionPermission[] = ['vars:write', 'directive:send'];

function issueKey(issue: LintIssue): string {
  return `${issue.targetType}|${issue.targetId}|${issue.message}`;
}

export function precheckStarlorePack(pack: StarlorePack): PackPrecheckResult {
  const seen = new Set<string>();
  const issues: LintIssue[] = [];
  const collect = (batch: LintIssue[]) => {
    for (const issue of batch) {
      const key = issueKey(issue);
      if (seen.has(key)) continue;
      seen.add(key);
      issues.push(issue);
    }
  };

  const worldbooks = pack.worldbooks ?? [];
  const attached = new Set<string>();
  for (const character of pack.characters ?? []) {
    const worldbook = worldbooks.find((w) => w.id === character.worldbookId);
    if (worldbook) attached.add(worldbook.id);
    collect(lintModPack({ character, worldbook }));
  }
  for (const worldbook of worldbooks) {
    if (!attached.has(worldbook.id)) collect(lintModPack({ worldbook }));
  }
  const exts = pack.extensions ?? [];
  if ((pack.textRules?.length ?? 0) > 0 || exts.length > 0) {
    collect(lintModPack({ regexRules: pack.textRules ?? [], extensions: exts }));
  }

  const extensionNotices = exts
    .filter((e) => (e.permissions?.length ?? 0) > 0)
    .map((e) => ({
      id: e.id,
      name: e.name,
      permissions: e.permissions,
      labels: e.permissions.map(
        (p) => `${PERMISSION_LABELS[p]?.label ?? p}${RISKY.includes(p) ? '（可写入）' : ''}`
      ),
      risky: e.permissions.some((p) => RISKY.includes(p)),
    }));

  const count = (s: LintIssue['severity']) => issues.filter((i) => i.severity === s).length;
  return {
    issues,
    errors: count('error'),
    warns: count('warn'),
    infos: count('info'),
    extensionNotices,
  };
}
