/// <reference types="vite/client" />

declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /** 构建时注入的多端同步中转地址，例如 https://your-domain.example/sync-relay */
  readonly VITE_SYNC_RELAY?: string;
  /** 构建时注入的更新检测镜像清单地址（例如 https://your-domain.example/version.json） */
  readonly VITE_UPDATE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
