/**
 * 联机同房 · 共享类型与控制器上下文。
 *
 * 从 useRoomChannel.ts 抽出：主文件只保留状态编排，host / guest 两条
 * 生命周期各自落在 useRoomHostController / useRoomGuestController。
 * 所有对外接口（RoomChannelState / RoomChannelActions / RoomChannel /
 * StartHostOptions）与原文件保持逐字一致。
 */
import type { MutableRefObject } from 'react';
import type { RelayHost } from '../../utils/relayHost.ts';
import type { RoomPeerClient } from '../../utils/roomPeerClient.ts';
import type { RoomSessionRecord } from '../../utils/roomSessionStore.ts';
import type {
  RoomBeatEvent,
  RoomCharacterSummary,
  RoomDirectiveEvent,
  RoomMember,
  RoomPhase as RoomPhaseValue,
  RoomRuleset,
  RoomSnapshot,
  RoomTurnEndEvent,
} from '../../utils/roomProtocol.ts';

export type RoomPhase = 'setup' | 'host' | 'guest';

export interface RoomChannelState {
  phase: RoomPhase;
  snapshot: RoomSnapshot | null;
  members: RoomMember[];
  /** host 权威下发的公开角色表（guest 选角以它为准） */
  characters: RoomCharacterSummary[];
  /** 邀请码（仅 host）：RM-<roomId>.<key> */
  invitationCode: string | null;
  busy: boolean;
  error: string | null;
  notice: string | null;
  /** 连接异常：guest 拉不到 host 或 host 发布持续失败 */
  linkDown: boolean;
  /** 正在用 sessionStorage 里的凭证静默重连 */
  restoring: boolean;
  /** 我在房间里的 peerId（用于从成员表解析自己的角色绑定） */
  myPeerId: string | null;
  /** DM 侧未认领的玩家指令收件箱 */
  directives: RoomDirectiveEvent[];
  /**
   * 战争迷雾：本端可见的私密 turnEnd（host 全量 / guest 仅自己批次），
   * 已按 messageId 去重、按回合排序；渲染时与公开 events 合并。
   */
  fogEvents: RoomTurnEndEvent[];
  /** 输入邀请码时预览到的 host 角色表（加入前就能选角） */
  previewCharacters: RoomCharacterSummary[] | null;
}

export interface RoomChannelActions {
  /**
   * 创建房间。options 用于把「剧本 / 规则模式 / 世界观简介 / 开放认领角色」
   * 随快照下发；不传则用当前存档兜底（lobby 阶段仍可再改）。
   */
  startHost: (name: string, options?: StartHostOptions) => Promise<void>;
  joinRoom: (code: string, name: string, characterId?: string, relayOverride?: string) => Promise<void>;
  leaveRoom: () => Promise<void>;
  /** 发送指令：mode=ic（默认）进 DM 收集箱；ooc 只进房间动态。返回 directiveId */
  sendDirective: (
    text: string,
    options?: { mode?: 'ic' | 'ooc'; characterName?: string }
  ) => Promise<string | null>;
  /** 玩家掷骰：本地计算后随心跳上抛 host，secretToDm 仅房主与本人可见 */
  sendRoll: (expression: string, secretToDm: boolean) => Promise<string | null>;
  /** host：广播导演节拍 */
  pushBeat: (beat: RoomBeatEvent['beat']) => void;
  /** 仅读取公开快照里的角色表，不加入房间；失败返回 null */
  fetchRoomPreview: (code: string) => Promise<RoomCharacterSummary[] | null>;
  /** host：指派 / 改派玩家角色 */
  assignMemberCharacter: (peerId: string, characterId: string | undefined) => void;
  /** host：把玩家移出房间 */
  kickMember: (peerId: string) => void;
  /** host：大厅 / 跑团阶段切换 */
  setRoomPhase: (phase: RoomPhaseValue) => void;
  /** guest：认领 / 放弃角色（null 表示放弃），host 端先到先得 */
  requestRole: (roleId: string | null) => Promise<void>;
  /** guest：大厅准备状态 */
  setPlayerReady: (ready: boolean) => Promise<void>;
  /**
   * host：把房主移交给指定成员。写控制帧后原 host 降级为普通 guest 留在房间；
   * 目标 guest 轮询到控制帧后用当前快照接管 R<roomId> 的写入与 seq 推进。
   */
  handoverHost: (peerId: string) => Promise<void>;
  /** 认领指令：fill=填入输入框；merge=把收件箱全部合并填入 */
  claimDirective: (directiveId: string, mode: 'fill' | 'merge') => void;
  dismissDirective: (directiveId: string) => void;
  dismissMessages: () => void;
}

export interface RoomChannel {
  state: RoomChannelState;
  relayUrl: string;
  usingDefaultRelay: boolean;
  actions: RoomChannelActions;
}

/** 建房选项：把剧本与大厅要素随快照一次性下发 */
export interface StartHostOptions {
  /** 剧本 / 存档 id；默认当前激活存档 */
  sessionId?: string;
  ruleset?: RoomRuleset;
  worldTitle?: string;
  worldSummary?: string;
  /** 开放认领的角色 id 列表（来自所选存档的登场角色） */
  playableRoleIds?: string[];
}

/** 会话元信息：用于按标签页持久化与静默重连 */
export interface SessionMeta {
  phase: 'host' | 'guest';
  roomId: string;
  keyStr: string;
  peerId: string;
  name: string;
  characterId?: string;
  /** guest 想认领 / 已认领的角色 id：刷新重连后继续按先到先得处理 */
  requestedRoleId?: string | null;
  ready?: boolean;
  /** guest 私密投递秘密；刷新重连复用同一个，否则历史迷雾块解不开 */
  memberSecret?: string;
  activeSessionId: string;
}

export const initialState: RoomChannelState = {
  phase: 'setup',
  snapshot: null,
  members: [],
  characters: [],
  invitationCode: null,
  busy: false,
  error: null,
  notice: null,
  linkDown: false,
  restoring: false,
  myPeerId: null,
  directives: [],
  fogEvents: [],
  previewCharacters: null,
};

/**
 * host / guest 控制器共享的运行时上下文：refs、状态写入器与持久化回调。
 * 由 useRoomChannel 在顶部一次性组装，两个控制器各自订阅需要的字段。
 */
export interface RoomControllerContext {
  hostRef: MutableRefObject<RelayHost | null>;
  peerRef: MutableRefObject<RoomPeerClient | null>;
  sessionMetaRef: MutableRefObject<SessionMeta | null>;
  lastPersistAtRef: MutableRefObject<number>;
  relayUrl: string;
  patchState: (patch: Partial<RoomChannelState>) => void;
  setState: (updater: (prev: RoomChannelState) => RoomChannelState) => void;
  mergeFogEvents: (events: RoomTurnEndEvent[]) => void;
  persistSession: (lastSeq?: number) => void;
  ensureRelayReachable: (overrideUrl?: string) => Promise<string | null>;
  /**
   * guest 收到指向自己的移交控制帧时的接管入口，由主 hook 在装配 host 控制器后回填。
   * 用 ref 而不是直接传函数：两个控制器互相独立创建，避免循环依赖。
   */
  takeOverAsHostRef: MutableRefObject<(() => Promise<void>) | null>;
}

export type { RoomSessionRecord };
