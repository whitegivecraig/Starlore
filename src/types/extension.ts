export type ExtensionPermission =
  | 'vars:read'
  | 'vars:write'
  | 'session:read'
  | 'directive:send'
  /** 读取公开房间状态（成员数 / 在线 / 当前节拍），不含任何私密剧情 */
  | 'room:read';

export interface StarloreExtension {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  mount: 'side-panel';
  enabled: boolean;
  permissions: ExtensionPermission[];
  html: string;
  updatedAt: number;
}
