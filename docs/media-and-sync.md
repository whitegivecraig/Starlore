# 生图、语音与多端加密同步

## 一、媒体导演（生图 / TTS / STT）

都在「设置 → 生图与语音」里配置；Base URL / Key 留空时默认复用文本模型接口。

| 供应商 | 生图 | 朗读（TTS） | 语音识别（STT） |
| --- | --- | --- | --- |
| OpenAI | `gpt-image-1` / `dall-e-3` | `gpt-4o-mini-tts` / `tts-1` | `whisper-1` / `gpt-4o-transcribe` |
| 智谱 GLM | `cogview-4` / `cogview-3-flash` | `glm-tts` | `glm-asr-2512` |
| 硅基流动 | `Kwai-Kolors/Kolors` / `FLUX.1-schnell` | `CosyVoice2-0.5B` | `SenseVoiceSmall` |

* **谁来写提示词**：`src/utils/mediaDirector.ts` 会先把角色卡与当前剧情发给文本模型，自动判断景别构图（特写 / 近景 / 中景 / 全景 / 空镜）或推断音色质感、语速与演绎提示；结果按「角色卡指纹 + 正文」缓存，模型未连接时自动退回关键词规则。
* **各厂商自动适配**：自动处理智谱 `cogview` 的尺寸档位、不带 `response_format`、`glm-tts` 的 `wav` 容器与音色映射（如 `nova` → `tongtong`），以及录音 `webm` 本地解码转 `wav` 上传。
* **本地图片压缩与存储**：生图结果压缩后优先存 `localStorage`，超过 5MB 自动转存分片 `IndexedDB`（配图独立剥离到 `media` 表），保证长剧情不掉帧。

---

## 二、多端加密同步（电脑 ↔ 手机）

在 **「设置 → 模型与数据 → 多端数据互通」** 中使用，支持三种方式：

1. **零配置局域网同步**：本地运行 `npm run dev` 或 `npm run preview` 时，Vite 服务内置了 `/__lan_sync` 内存级密文中转（默认 24 小时过期）。同 Wi-Fi 下留空同步中转地址即可直接互传，生成的直达链接会自动把 `localhost` 替换为本机局域网 IP。
2. **云端加密短码**：`SL-XXXXXXXX.xxxxxxxx…`，整包先 gzip 再做 **ChaCha20-Poly1305 端到端加密**，密钥只写在同步码中，中转端仅存密文解不开；默认保留 7 天。
3. **离线压缩码**：`SL1:…`，完全不经过任何服务器，适合纯文字跨设备粘贴迁移。

导入时支持 **全量覆盖** 与 **智能合并**（同存档冲突时保留较新一份、另一份存为同步副本；并可勾选保留本机 API 与生图/语音设置）。

### 自托管同步中转服务

除 `workers/sync-worker.js`（Cloudflare Workers + KV）外，仓库内还提供零第三方依赖的 Python 版 `server/sync-relay.py`：

```bash
scp server/sync-relay.py root@<your-host>:/opt/starlore-sync/relay.py
# systemd: Environment=SYNC_DATA_DIR=/var/lib/starlore-sync，监听 127.0.0.1:8099
# nginx:   location ^~ /sync-relay/ { proxy_pass http://127.0.0.1:8099/; }
```

构建前端时可通过环境变量注入默认中转地址：

```bash
VITE_BASE=rp VITE_SYNC_RELAY=https://your-domain.example/sync-relay npm run build
```

> 加密实现采用纯 JS 版 ChaCha20-Poly1305（而非依赖 HTTPS 的 `crypto.subtle`），因此在内网 `http://` 环境下也能正常加密同步。
