/**
 * 联机房间 · 标签页级会话凭证（sessionStorage）
 *
 * 只存「这个标签页当前在哪个房间、以什么身份」的最小凭证：
 * roomId / keyStr / peerId / phase / 昵称 / 角色 / lastSeq / activeSessionId。
 * sessionStorage 天然按标签页隔离、关页即清，不跨设备不同步，避免密钥长期落盘。
 * 刷新页面后 useRoomChannel 用它静默重连：host 从 initialSnapshot 续播，guest 从 lastSeq 续读。
 */

const STORAGE_KEY = 'starlore:room-session:v1';
/** 记录保留时长：超过视为过期（防同一标签页隔天回到早已解散的房间反复重连） */
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export interface RoomSessionRecord {
  savedAt: number;
  phase: 'host' | 'guest';
  roomId: string;
  /** 邀请码里的固定密钥；只在本标签页内保存，绝不上传中转明文 */
  keyStr: string;
  peerId: string;
  name: string;
  characterId?: string;
  /** guest 想认领 / 已认领的角色 id；刷新重连后随上行恢复，host 端继续按先到先得处理 */
  requestedRoleId?: string | null;
  /** 大厅准备状态 */
  ready?: boolean;
  /**
   * guest 侧私密投递秘密：刷新重连必须复用，否则 host 派生的槽位密钥会变，
   * 自己此前的迷雾剧情块将解不开。host 不需要（它持有主密钥）。
   */
  memberSecret?: string;
  /** guest 已消费到的快照 seq；host 恢复时不用（走快照本身） */
  lastSeq: number;
  activeSessionId: string;
}

function safeStorage(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null; // 隐私模式等场景下访问会抛错
  }
}

export function saveRoomSession(record: RoomSessionRecord): void {
  const storage = safeStorage();
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {
    // 写入失败（配额/禁用）不影响房间内体验，下次再试
  }
}

/** 读取并做时效校验；过期或结构损坏一律当作没有会话 */
export function loadRoomSession(): RoomSessionRecord | null {
  const storage = safeStorage();
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const rec = JSON.parse(raw) as RoomSessionRecord;
    if (
      !rec ||
      (rec.phase !== 'host' && rec.phase !== 'guest') ||
      typeof rec.roomId !== 'string' ||
      typeof rec.keyStr !== 'string' ||
      typeof rec.peerId !== 'string'
    ) {
      return null;
    }
    if (typeof rec.savedAt !== 'number' || Date.now() - rec.savedAt > SESSION_TTL_MS) {
      clearRoomSession();
      return null;
    }
    return rec;
  } catch {
    return null;
  }
}

export function clearRoomSession(): void {
  const storage = safeStorage();
  if (!storage) return;
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // 忽略
  }
}
