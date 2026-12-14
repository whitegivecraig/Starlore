/**
 * 联机房间 · host 侧 RelayHost 回调工厂。
 *
 * 三处共用且行为逐字一致：开播、guest 移交后接管、断线恢复续播。
 * 只做事件转发，不渲染 UI。
 */
import { addRoomUnread } from '../useRoomStatus.ts';
import type { RoomDirectiveEvent, RoomSnapshot } from '../../utils/roomProtocol.ts';
import type { RoomControllerContext } from './roomChannelTypes.ts';
import { appendUniqueDirective } from './roomChannelHelpers.ts';

export interface HostHandlerDeps {
  patchState: RoomControllerContext['patchState'];
  setState: RoomControllerContext['setState'];
  mergeFogEvents: RoomControllerContext['mergeFogEvents'];
}

export function buildHostHandlers(deps: HostHandlerDeps) {
  const { patchState, setState, mergeFogEvents } = deps;
  return {
    onSnapshot: (snapshot: RoomSnapshot) =>
      setState((prev) => ({
        ...prev,
        snapshot,
        members: snapshot.members,
        characters: snapshot.characters,
        linkDown: false,
      })),
    onMembersChange: (members: RoomSnapshot['members']) => patchState({ members }),
    // guest 的指令进入 DM 的收件箱队列，由 DM 手动认领填入输入框
    onDirective: (directive: RoomDirectiveEvent) => {
      setState((prev) => ({
        ...prev,
        directives: appendUniqueDirective(prev.directives, directive),
      }));
      addRoomUnread(1);
    },
    // 私密回合事件全量回调（DM 视角），与公开 events 合并渲染
    onFogEvents: mergeFogEvents,
    onError: (e: Error) => patchState({ linkDown: true, error: e.message }),
  };
}
