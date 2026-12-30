# 自建同步与联机房间中转部署指南

星语剧场（Starlore）的**多端加密同步**与**联机同房跑团**共用同一套轻量化 HTTP 密文中转接口：

- 中转服务**只存密文**（客户端使用 ChaCha20-Poly1305 端到端加密），服务端无法解密剧情、角色卡与存档。
- 默认情况下，公开站点可能会把请求打到站点自带的 `/sync-relay`；**如果你和朋友长期开房或多人同时使用，强烈建议自己部署一个独立中转**（免费 Cloudflare Worker 或一台小 VPS 即可），避免把所有房间都挂在作者/公共服务器上。

---

## 一、方案对比与选择

| 部署方式 | 适合人群 | 费用 / 依赖 | 包含能力 |
| --- | --- | --- | --- |
| **Cloudflare Workers 一键部署（推荐）** | 无服务器、3 分钟免费上线 | Cloudflare 免费额度即可 | 同步 + 联机 + 可选 `/llm-proxy` 跨域代理（二合一） |
| **Render 云容器一键部署** | 不想折腾 `workers.dev` 访问或命令行 | Render 免费/基础容器 | 同步 + 联机 + 可选 `/llm-proxy` 跨域代理（三合一） |
| **Docker 单行命令 / Compose** | 有自己的 Linux VPS / 群晖 / 飞牛 NAS | Docker（支持 amd64 & arm64） | 同步 + 联机 + 可选 `/llm-proxy` 跨域代理（三合一） |
| **Python + systemd + Nginx** | 想零第三方依赖跑在宿主机 | Python 3.6+（标准库无外部包） | 同步 + 联机 + 可选 `/llm-proxy` 跨域代理 |
| **局域网零配置（内置）** | 同 Wi-Fi 下电脑与手机本地联机 | Node.js（`VITE_LAN_SYNC=1`） | 24 小时内存级同步与联机 |

---

## 二、方案一：Cloudflare Workers 二合一（零服务器推荐）

仓库代码：[workers/all-in-one-worker.js](../workers/all-in-one-worker.js)、[workers/wrangler.jsonc](../workers/wrangler.jsonc)（旧版拆分的 `sync-worker.js` / `llm-proxy.js` 仍保留兼容）。

### 方式 A：官方一键部署（免命令行、自动建 KV）

1. 点击一键部署链接：  
   `https://deploy.workers.cloudflare.com/?url=https://github.com/whitegivecraig/Starlore/tree/main/workers`
2. 登录 Cloudflare 账号，按页面提示确认创建 KV `SYNC_KV` 并点击 **Deploy**。
3. （可选）如需同时为 Web 端提供 **CORS 跨域模型代理**，进入该 Worker 的 **Settings → Variables and Secrets**，新增一个 Secret：`PROXY_AUTH_TOKEN`（自定义长随机口令）。
4. 访问你的 Worker 地址（如 `https://starlore-sync-relay.<你的子域>.workers.dev`），看到 `{"ok":true,"service":"starlore-sync-relay",...}` 即部署成功。

### 方式 B：网页控制台手动复制（无需 GitHub 授权）

1. 登录 Cloudflare Dashboard，进入 **Storage & Databases → KV**，新建 Namespace（例如 `SYNC_KV`）。
2. 进入 **Workers & Pages → Create → Create Worker**，点击 **Edit code**，把 [workers/all-in-one-worker.js](../workers/all-in-one-worker.js) 粘贴覆盖并 **Deploy**（应用内「同步/联机中转设置 → 3 分钟免费自建」也支持一键复制该代码）。
3. 在 **Settings → Bindings → Add → KV Namespace** 中绑定变量名 `SYNC_KV` 到第 1 步创建的 Namespace；如需跨域代理，再添 `PROXY_AUTH_TOKEN` 变量。

### 方式 C：Wrangler CLI 部署

```bash
cd workers
npx wrangler login
npx wrangler kv namespace create SYNC_KV   # 把输出的 id 填进 wrangler.jsonc
npx wrangler deploy
```

> **提示**：国内部分网络环境访问默认 `*.workers.dev` 域名可能较慢或受阻，在 Cloudflare Worker 的 **Settings → Domains & Routes** 中绑定一个自己的自定义域名即可稳定直连；或直接改用下方 Render / Docker 方案。

---

## 二点五、方案一点五：Render 云容器一键部署

仓库蓝图：[render.yaml](../render.yaml)

1. 访问：`https://render.com/deploy?repo=https://github.com/whitegivecraig/Starlore`
2. 按提示确认创建 Web Service（可选填写 `PROXY_AUTH_TOKEN` 开启 `/llm-proxy`）。
3. 等待构建完成后，复制分配的 `https://*.onrender.com` 地址填进应用即可。

---

## 三、方案二：Docker 单行命令 / Compose（VPS / 群晖 / 飞牛 NAS）

仓库镜像会自动推送到 GitHub Container Registry（支持 `linux/amd64` 与 `linux/arm64`），连 `git clone` 都不用，一行命令直接跑起：

```bash
docker run -d --name starlore-relay --restart unless-stopped \
  -p 8099:8099 \
  -v starlore_relay_data:/data \
  -e PROXY_AUTH_TOKEN="替换为你的长随机口令" \
  ghcr.io/whitegivecraig/starlore-relay:latest
```

如果你更习惯从源码目录用 Compose 管理（见 [server/Dockerfile](../server/Dockerfile)、[server/docker-compose.yml](../server/docker-compose.yml)）：

```bash
git clone https://github.com/whitegivecraig/Starlore.git
cd Starlore/server

# 按需修改 docker-compose.yml 中的环境变量（如 SYNC_ALLOWED_ORIGIN）
docker compose up -d
```

服务默认监听宿主机 `127.0.0.1:8099`，再通过 Nginx / Caddy 反代到 HTTPS 域名即可（Nginx 片段见 [server/nginx-sync-relay.conf](../server/nginx-sync-relay.conf)）。

如果只需验证本机运行是否正常：

```bash
curl http://127.0.0.1:8099/
# 应返回：{"ok": true, "service": "starlore-sync-relay", "ttl": 604800, "roomTtl": 43200}
```

---

## 四、方案三：原生 Python + systemd + Nginx（零依赖）

仓库文件：
- 主程序：[server/sync-relay.py](../server/sync-relay.py)（兼容 Python 3.6+，无任何 `pip` 依赖）
- systemd 模板：[server/starlore-sync.service](../server/starlore-sync.service)
- Nginx 反代片段：[server/nginx-sync-relay.conf](../server/nginx-sync-relay.conf)

在服务器执行：

```bash
# 1. 准备目录与程序
sudo mkdir -p /opt/starlore-sync /var/lib/starlore-sync
sudo cp server/sync-relay.py /opt/starlore-sync/sync-relay.py
sudo chown -R www-data:www-data /var/lib/starlore-sync

# 2. 安装并启动 systemd 服务
sudo cp server/starlore-sync.service /etc/systemd/system/starlore-sync.service
sudo systemctl daemon-reload
sudo systemctl enable --now starlore-sync
sudo systemctl status starlore-sync
```

3. 把 [server/nginx-sync-relay.conf](../server/nginx-sync-relay.conf) 的 `location ^~ /sync-relay/ { ... }` 块放进你的 Nginx `server { ... }` 配置中，然后重载 Nginx：

```bash
sudo nginx -t && sudo systemctl reload nginx
```

4. 验证线上接口：

```bash
curl https://你的域名/sync-relay/
```

---

## 五、方案四：局域网零配置（同 Wi-Fi / 桌面与手机直连）

不需要任何公网服务器，适合同一路由器下本地跑团或电脑↔手机传存档：

```bash
# Linux / macOS
VITE_LAN_SYNC=1 npm run dev

# Windows PowerShell
$env:VITE_LAN_SYNC='1'; npm run dev
```

启动后同 Wi-Fi 下打开控制台打印的局域网地址（`http://192.168.x.x:5173`），保持「同步中转地址」留空即可自动使用内置 `/__lan_sync`。

---

## 六、如何在应用中使用自己的中转

1. **推荐（无需重新构建，随时可换）**：
   - 打开 **「联机房间」** 面板 → 点击 **「填写自建中转」** → 粘贴你的 Worker / 域名地址（例如 `https://your-worker.workers.dev` 或 `https://your-domain.com/sync-relay`）→ 点击 **「保存并测速」**。
   - 也可以在 **「设置 → 同步与关于 → 多端同步」** 点「生成同步码 / 导入同步码」，在弹窗的「同步中转服务地址」里填写，**多端同步**与**联机房间**会自动共用该地址。
   - **联机提示**：房主（DM）和所有加入的玩家需要填写**同一个中转地址**，才能用邀请码 `RM-...` 找到彼此。
2. **构建期注入默认中转（适合自己托管整套前端站点）**：
   ```bash
   VITE_SYNC_RELAY=https://your-domain.com/sync-relay npm run build
   ```

---

## 七、常用环境变量说明（`sync-relay.py`）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `SYNC_HOST` | `127.0.0.1` | 监听地址（Docker 中设为 `0.0.0.0`） |
| `SYNC_PORT` | `8099` | 监听端口 |
| `SYNC_DATA_DIR` | `/var/lib/starlore-sync` | 密文落盘目录 |
| `SYNC_PREFIX` | `/sync-relay` | 路由前缀；若 Nginx 已用 `proxy_pass http://127.0.0.1:8099/;` 剥离前缀，可设为空 |
| `SYNC_TTL` | `604800`（7 天） | `SL-` 同步码过期时间（秒） |
| `SYNC_ROOM_TTL` | `43200`（12 小时） | `R*` 联机房间通道过期时间（秒），避免长期积压旧房间文件 |
| `SYNC_MAX` | `12582912`（12MB） | 单次同步包最大字节数 |
| `SYNC_ALLOWED_ORIGIN` | `*` | CORS 允许的 Origin，公开部署建议填你的前端域名 |
| `PROXY_AUTH_TOKEN` | 空（禁用） | `/llm-proxy` 鉴权令牌；未配置时 `/llm-proxy` 返回 503，不影响同步与联机房间 |
