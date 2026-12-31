# MC 服务器状态 · server.mc.ohtoai.top

一个运行在 **Cloudflare Workers** 上的 Minecraft Java 服务器状态页：访客免登录查看服务器在线状态、玩家数量、版本、延迟、MOTD 与近期在线率；管理员通过 **ohtoai SSO** 登录 `/admin` 管理要检测的服务器；同时提供公开的 JSON 状态 API（`/api/v1/status/java/{address}`）、主页同款 SVG 状态图 API（`/api/v1/card/java/{address}`）和在线人数历史 API（`/api/v1/history/java/{address}?range=1h|2h|4h|24h`），可查询后台已添加且公开展示的服务器。

站点地址：<https://server.mc.ohtoai.top/>（部署后生效）

![状态页首页](docs/home.png)

## 功能

- **真实协议检测**：通过 `cloudflare:sockets` 直接连接服务器，完成 Minecraft Java 版 Server List Ping（Handshake → Status → Ping/Pong），拿到真实玩家数、版本、MOTD 与 TCP 延迟，不依赖第三方 API。
- **自动 SRV 解析**：端口留空时通过 Cloudflare DNS-over-HTTPS 查询 `_minecraft._tcp.<host>`，按优先级 / 权重选择目标；没有 SRV 记录时回退 25565。
- **免费套餐兜底**：直连失败或当前 Workers 套餐未开放原始 TCP 时，自动回退到 [mcsrvstat.us](https://api.mcsrvstat.us/)；也可以显式设置 `PING_MODE=socket` 或 `PING_MODE=api`。
- **MOTD 完整渲染**：支持传统 `§` 格式代码（含 `§#RRGGBB` / Bungee 十六进制）、JSON Chat Component、命名颜色与粗体 / 斜体 / 下划线 / 删除线。服务端只输出纯文本片段，前端用 `textContent` 渲染，不存在 HTML 注入。
- **状态页**：在线 / 离线 / 待检测状态、玩家数进度条、版本、延迟、MOTD、在线玩家样本、最近 48 次心跳条、在线率、服务器图标（只接受真正的 PNG data URI）与总体概览；采用与 `dash.ohtoai.top` 相同的按需刷新模式（页面加载时读取一次、不自动轮询，手动刷新需 SSO 登录），明暗主题，移动端适配。
- **ohtoai SSO 管理后台**：`/admin` 登录、按 `server:admin:access` 权限放行；支持添加 / 编辑 / 删除服务器、设置域名与端口、备注、排序、是否公开展示；支持单台检测与全部检测。名称可留空，点击「读取服务器信息」会从 MOTD 第一行建议名称并预览图标、版本、玩家与 MOTD。
- **公开 API v1**：`/api/v1/status/java/{address}` 返回 JSON 状态，`/api/v1/card/java/{address}` 返回与主页卡片一致的 SVG 状态图，`/api/v1/history/java/{address}` 返回在线人数历史；只允许查询后台已添加且公开展示的服务器（未收录/隐藏统一 404，不触发探测），`CORS *`，支持 `theme` / `layout` / `title` / `history` / `range` / `icon` 等参数，带 `ETag` / `304` 与快照/渲染结果缓存，不写 D1。
- **在线人数曲线**：每张服务器卡片可展开「人数」面板，按 1h / 2h / 4h / 24h 切换，内联 SVG 折线图展示在线人数、峰值 / 平均 / 当前人数与在线率；历史由 Cron 每 5 分钟记录一次，按需加载并缓存 90 秒。同一份曲线也可通过 `/api/v1/chart/java/{address}` 获得服务端渲染的 SVG 图片，直接嵌入网页或 Markdown。
- **定时检测与历史**：Cron Trigger 每 5 分钟检测所有服务器；每次结果写入 D1 并追加历史样本（每台最多 288 条）。公开接口只在状态缺失或超过 15 分钟未更新时自动补测，正常情况下直接复用 Cron 维护的最新快照，访客访问不会反复触发检测。
- **安全默认值**：管理会话 Cookie 为 HMAC 签名、HttpOnly、SameSite=Lax、HTTPS 下自动 Secure；OAuth 2.1 + PKCE + state Cookie；同源 CSRF 检查；实时权限校验；严格 CSP；D1 全部使用预编译语句。

![管理后台](docs/admin.png)

![读取服务器信息并自动建议名称](docs/admin-preview.png)

## 技术架构

```text
浏览器
  ├─ 公开状态页 / (Workers Static Assets)
  └─ /admin 管理后台 (Workers Static Assets + Worker 鉴权)
            │
            ▼
Cloudflare Worker（Hono）
  ├─ GET  /api/status          公开状态（D1 快照；缺失/超 15 分钟补测；?refresh=1 需 SSO 管理员）
  ├─ /api/v1/*                 公开 JSON 状态 / SVG 状态图（仅后台已收录且公开的服务器；Cache API + ETag，不写 D1）
  ├─ /api/admin/*              ohtoai SSO 登录、CRUD、手动检测、服务器信息预览
  ├─ scheduled()               Cron 每 5 分钟检测全部服务器
  │
  ├── cloudflare:sockets ──────► Minecraft 服务器 TCP 25565 / 自定义端口
  │       └─ DoH 查询 SRV（cloudflare-dns.com）
  ├── https://api.mcsrvstat.us 直连失败时的回退
  ├── Service Binding ─────────► sso-auth（/token、/internal/validate、/internal/user-permission）
  └── D1（mc-apps-db，mc.* 应用共用） mc_status_servers / mc_status_snapshots
```

- **Workers Static Assets** 直接提供 `public/` 下的 HTML、CSS、JS、SVG，不消耗 Worker 请求额度；只有 `/api/*`、`/admin`、`/admin/` 进入 Worker。
- **D1** 使用通用的共用库 `mc-apps-db` 保存服务器配置与最近一次检测结果 / 历史；本应用的表都以 `mc_status_` 开头，快照表随服务器删除而清理。
- **SSO** 只负责证明身份：登录成功后签发本站自己的 `server_admin` 会话 Cookie，不把 SSO 令牌放进浏览器，也不在服务端保存 SSO 令牌（无状态，无需额外 KV）。

## 多个 mc.* 应用共用 D1

D1 有「每个账户可创建的数据库数量」上限，所以本项目不再使用专属数据库，而是共用通用的 **`mc-apps-db`**。多个 mc.* 应用只需要在各自的 `wrangler.jsonc` 里填写同一个 `database_id`，无需为每个应用新建 D1。

为避免共用时互相干扰，本项目做了两层隔离：

| 项目 | 本应用使用的名字 | 说明 |
| --- | --- | --- |
| 数据库 | `mc-apps-db` | 通用名称，可按团队约定调整；绑定名仍是 `DB` |
| 表前缀 | `mc_status_` | `mc_status_servers`、`mc_status_snapshots` 及对应索引 |
| 迁移记录表 | `mc_status_migrations` | 通过 `d1_databases[0].migrations_table` 配置，避免与默认的 `d1_migrations` 冲突 |

**其他应用接入同一 D1 时：**

1. 在自己的 `wrangler.jsonc` 填同一个 `database_id`（`database_name` 可以保持 `mc-apps-db`）。
2. 所有表、索引使用自己的应用前缀（例如 `mc_head_*`），不要复用 `mc_status_*`。
3. 在 `d1_databases[0]` 设置独立的 `migrations_table`（例如 `"mc_head_migrations"`）。Wrangler 4.170 起支持该字段；这样各应用可以继续用自己的 `migrations/0001_xxx.sql` 文件名，`d1 migrations apply` 只读取和写入自己的迁移记录表，不会把其他应用的迁移当成冲突。
4. 如果其他应用仍使用默认的 `d1_migrations`，也不需要改动；本应用不会读写它。

本地开发同理：`npm run db:migrate:local` 也只会把本应用的迁移记录写入 `mc_status_migrations`；重置本地库只需删除 `.wrangler/state`，不影响线上。

## 目录结构

```text
server/
├─ wrangler.jsonc                 Cloudflare Workers / D1 / Cron / 自定义域名配置
├─ package.json
├─ tsconfig.json
├─ migrations/
│  ├─ 0001_init.sql               mc_status_servers 与 mc_status_snapshots 表
│  ├─ 0002_seed_example.sql       首次迁移时放入示例服务器 xcon.top
│  └─ 0003_srv.sql                记录 SRV 解析目标（srv_host / srv_port）
├─ worker/
│  ├─ index.ts                    Hono 入口、站内 API、静态页面路由、scheduled()
│  ├─ env.ts                      绑定与变量类型
│  ├─ routes/
│  │  ├─ admin.ts                 ohtoai SSO、管理 API 与服务器信息预览
│  │  └─ public-api.ts            公开 API v1（JSON / SVG、缓存、ETag）
│  └─ lib/
│     ├─ protocol.ts              VarInt / 封包 / status 解析 / favicon 校验
│     ├─ ping.ts                  TCP Server List Ping 与 mcsrvstat 回退
│     ├─ srv.ts                   DoH SRV 查询与目标解析
│     ├─ mcsrvstat.ts             mcsrvstat.us 响应解析
│     ├─ motd.ts                  MOTD（§ 与 JSON 组件）解析
│     ├─ card.ts                  主页同款 SVG 状态图渲染（card / compact）
│     ├─ suggest.ts               从 MOTD 第一行推导后台名称建议
│     ├─ validation.ts            地址 / 端口 / 名称校验
│     ├─ store.ts                 D1 读写与历史样本
│     ├─ service.ts               检测调度、过期补测
│     ├─ sso.ts                   OAuth 2.1 / OIDC 登录与实时权限查询
│     ├─ auth.ts                  管理会话 Cookie 与 requireAdmin
│     ├─ crypto.ts                HMAC / SHA-256 / 随机 token
│     └─ http.ts                  ApiError、JSON 解析、CSRF / Secure 判定
├─ public/                        首页、管理后台、样式、脚本、favicon、_headers
├─ scripts/
│  ├─ smoke.mjs                   只读冒烟测试（本地或线上）
│  └─ e2e-sso.mjs                 内置模拟 SSO 的完整端到端测试
├─ tests/                         Node 原生测试（协议 / MOTD / SRV / 校验 / 签名）
└─ docs/                          README 截图
```

## 本地开发

要求 Node.js **>= 22.18**（单元测试直接运行 TypeScript，依赖 Node 原生类型擦除；Wrangler 版本固定在 `~4.170.0` 以兼容该 Node 版本）。

```bash
npm install
npm run db:migrate:local      # 初始化本地 D1，并写入示例服务器 xcon.top
cp .dev.vars.example .dev.vars
# 编辑 .dev.vars，填入 SSO 客户端密钥与随机值
npm run dev                   # http://127.0.0.1:8788
```

打开 <http://127.0.0.1:8788/> 即可看到 `xcon.top` 的实时状态。未配置 SSO 时公开页正常工作，`/admin` 会提示「SSO 尚未配置」。

本地 D1 数据保存在 `.wrangler/state`，删除该目录后重新执行 `npm run db:migrate:local` 可重置。

### 本地接入 ohtoai SSO

`npm run e2e:sso` 使用的模拟 SSO 只用于自动化测试；要在本地用真实账户登录，需要在 `sso.ohtoai.top` 注册客户端时同时登记本地回调（见部署章节），然后在 `.dev.vars` 填写：

```dotenv
SESSION_SECRET=<至少 16 字符随机值>
SSO_STATE_SECRET=<至少 16 字符随机值>
SSO_ISSUER=https://sso.ohtoai.top
SSO_CLIENT_ID=server
SSO_CLIENT_SECRET=<注册客户端时返回的 secret>
SSO_REDIRECT_URI=http://127.0.0.1:8788/api/admin/sso/callback
SSO_INTERNAL_SECRET=<与 sso-auth 的 INTERNAL_SECRET 相同>
# 本地 wrangler dev 通常不启动 sso-auth Service Binding，允许回退到公网 issuer
SSO_ALLOW_PUBLIC_FALLBACK=true
# 仅本地：放行 wrangler dev 重写请求 URL 后来自同机 loopback 的写请求
DEV_MODE=true
```

访问 <http://127.0.0.1:8788/admin>，用拥有 `server:admin:access` 权限的 SSO 账户登录。生产环境不要设置 `DEV_MODE`。

### 用模拟 SSO 跑端到端测试

`scripts/e2e-sso.mjs` 会在 `127.0.0.1:8789` 启动临时模拟授权服务器，验证登录、PKCE、state、权限拒绝、CSRF、增删改查、检测与公开接口。将 `.dev.vars` 临时改为：

```dotenv
SESSION_SECRET=local-test-session-secret-0123456789
SSO_STATE_SECRET=local-test-state-secret-0123456789
SSO_ISSUER=http://127.0.0.1:8789
SSO_CLIENT_ID=server
SSO_CLIENT_SECRET=mock-client-secret
SSO_REDIRECT_URI=http://127.0.0.1:8788/api/admin/sso/callback
SSO_INTERNAL_SECRET=mock-internal-secret
SSO_ALLOW_PUBLIC_FALLBACK=true
DEV_MODE=true
```

重启 `npm run dev` 后，在另一个终端运行：

```bash
npm run e2e:sso
```

脚本会自行创建并删除一台隐藏的离线测试服务器，不会改动 `xcon.top`。

## 测试与检查

| 命令 | 说明 |
| --- | --- |
| `npm test` | 63 个单元测试：VarInt / 封包 / status / favicon、MOTD、SRV、mcsrvstat 解析、SVG 状态图 / 人数曲线、人数历史窗口、名称建议、输入校验、签名与 CSRF |
| `npm run typecheck` | `tsc --noEmit` 类型检查 |
| `npm run smoke` | 只读冒烟测试，默认请求 `http://127.0.0.1:8788`；可设 `SMOKE_BASE_URL=https://server.mc.ohtoai.top` 检查线上 |
| `npm run e2e:sso` | 需要本地 dev 以模拟 SSO 配置运行，见上节 |

## 部署到 Cloudflare

### 0. 前置条件

- `mc.ohtoai.top` 区域已托管在当前 Cloudflare 账号下，Worker 可以自动绑定 `server.mc.ohtoai.top`。
- `sso-auth` Worker 与 `https://sso.ohtoai.top` 正常运行，并持有 `ADMIN_TOKEN` / `INTERNAL_SECRET`。
- 已执行 `npx wrangler login`（或配置 `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`）。

### 1. 复用或创建通用 D1，并执行迁移

本项目默认使用通用的共享库 `mc-apps-db`（绑定名 `DB`）。

- **已经有共用的 `mc-apps-db`**：执行 `npx wrangler d1 list` 找到它的 `database_id`，直接填进 `wrangler.jsonc` 的 `d1_databases[0].database_id`（替换 `REPLACE_WITH_SHARED_MC_D1_DATABASE_ID`），不要重复创建。
- **还没有共享库**：执行下面的命令创建，再把返回的 `database_id` 填进去：

```bash
npx wrangler d1 create mc-apps-db
```

然后应用本应用的迁移：

```bash
npm run db:migrate:remote
```

迁移记录写入独立的 `mc_status_migrations` 表，只创建 / 更新 `mc_status_*` 表和索引，不会改动共用库里其他应用的表。`0002_seed_example.sql` 只会在本应用的 `mc_status_servers` 表为空时插入示例服务器 `xcon.top`，部署后可以在管理后台修改或删除。

### 2. 在 sso.ohtoai.top 注册客户端

回到 SSO 仓库（与 `mc.ohtoai.top` 同级的 `sso.ohtoai.top/`）：

```bash
cd ../../sso.ohtoai.top
SSO_ADMIN_TOKEN=<与 sso-auth 的 ADMIN_TOKEN 相同> npm run register-client -- \
  --origin https://sso.ohtoai.top \
  --client-id server \
  --name "MC 服务器状态" \
  --redirect-uri https://server.mc.ohtoai.top/api/admin/sso/callback \
  --redirect-uri http://127.0.0.1:8788/api/admin/sso/callback \
  --scope "openid profile email" \
  --trusted
```

也可以把 Admin Token 用 `--admin-token <token>` 传入（Windows PowerShell 下更方便）。

- `client_secret` 只在注册时显示一次，下一步写入 Secret。
- `--trusted` 会跳过首次授权确认页；去掉它则需要用户首次登录时点一次同意。
- 不传 `--permission` 时 SSO 会默认注册 `admin:access`，完整权限名即 `server:admin:access`。
- 以后修改回调或 scope 时可重新执行同一命令（默认保留原 secret，加 `--rotate-secret` 轮换）。

### 3. 配置 Worker Secrets

回到 `server/` 目录：

```bash
cd ../mc.ohtoai.top/server
npx wrangler secret put SSO_CLIENT_SECRET    # 上一步返回的 client_secret
npx wrangler secret put SSO_INTERNAL_SECRET  # 与 sso-auth 的 INTERNAL_SECRET 相同
npx wrangler secret put SSO_STATE_SECRET     # openssl rand -base64 32
npx wrangler secret put SESSION_SECRET       # openssl rand -base64 32
```

`wrangler.jsonc` 已配置好非机密变量与 Service Binding：

```jsonc
"services": [{ "binding": "SSO_AUTH", "service": "sso-auth" }],
"vars": {
  "SSO_ISSUER": "https://sso.ohtoai.top",
  "SSO_CLIENT_ID": "server",
  "SSO_REDIRECT_URI": "https://server.mc.ohtoai.top/api/admin/sso/callback",
  "PING_MODE": "auto",
  "PING_TIMEOUT_MS": "4500",
  "STATUS_STALE_SECONDS": "900"
}
```

### 4. 部署

```bash
npm run deploy
```

首次部署会按 `routes` 自动绑定 `server.mc.ohtoai.top`，并注册 `*/5 * * * *` 的 Cron Trigger。验证：

```bash
curl https://server.mc.ohtoai.top/api/health
SMOKE_BASE_URL=https://server.mc.ohtoai.top npm run smoke
```

如果自定义域名绑定失败，请确认 `mc.ohtoai.top` 区域在当前 Cloudflare 账号中，或在 Dashboard 手动添加 Custom Domain 后重试。

### 5. 授予管理权限

打开 <https://sso.ohtoai.top/console>，为需要管理本站的账户分配包含 `server:admin:access`（或通配符）的权限组，然后访问：

<https://server.mc.ohtoai.top/admin>

首次登录后会回到后台；如果提示「没有管理权限」，说明账户所在权限组还没有 `server:admin:access`。权限变更后重新登录即可生效（权限检查结果在 Worker 内缓存 30 秒）。

## 配置项

| 变量 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- |
| `SSO_ISSUER` | 是 | `https://sso.ohtoai.top` | 授权服务器 origin，必须与 issuer 一致 |
| `SSO_CLIENT_ID` | 是 | `server` | 在 SSO 注册的客户端 ID；权限名即 `<client_id>:admin:access` |
| `SSO_REDIRECT_URI` | 是 | `https://server.mc.ohtoai.top/api/admin/sso/callback` | 必须与注册值逐字符一致 |
| `PING_MODE` | 否 | `auto` | `auto`：TCP 直连失败后回退 mcsrvstat；`socket`：仅直连；`api`：仅 mcsrvstat |
| `PING_TIMEOUT_MS` | 否 | `4500` | TCP 检测总超时（1500–15000 ms，含读取与 Ping/Pong） |
| `STATUS_STALE_SECONDS` | 否 | `900` | 公开接口只有在状态缺失或超过该秒数未更新时才自动补测（60–3600）；正常由 Cron 每 5 分钟更新 |
| `MINECRAFT_PROTOCOL` | 否 | `765` | 握手包里的协议版本，仅用于兼容性；服务器仍会返回自身版本 |
| `SSO_ALLOW_PUBLIC_FALLBACK` | 否 | — | 仅本地开发设为 `true`，Service Binding 返回 503 时允许直连公网 issuer |
| `DEV_MODE` | 否 | — | 仅本地开发设为 `true`，允许 loopback Origin 的写请求；生产环境不要设置 |

Secrets：`SSO_CLIENT_SECRET`、`SSO_INTERNAL_SECRET`、`SSO_STATE_SECRET`（≥16 字符）、`SESSION_SECRET`（≥16 字符）。

## 公开 API（`/api/v1`）

公开 API 只允许查询**后台已添加且开启「在公开状态页展示」的服务器**。未收录或隐藏的地址统一返回 `404`（`code: "SERVER_NOT_TRACKED"`），不会触发实时探测（负缓存 30 秒），避免被当作任意端口探测服务或消耗额度。需要公开新服务器时，在 `/admin` 添加或编辑并勾选公开展示即可。

所有 `/api/v1` 接口支持 `GET`、`HEAD`、`OPTIONS`，返回 `Access-Control-Allow-Origin: *` 与 `ETag`，可用 `If-None-Match` 获得 `304`。

### JSON：`GET /api/v1/status/java/{address}`

`{address}` 支持 `xcon.top`、`xcon.top:25565`、`119.114.103.202:25565`、`[2001:db8::1]:25565`（URL 编码为 `%5B2001%3Adb8%3A%3A1%5D:25565`）。后台未填端口与显式 `25565` 视为同一地址。

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `timeout` | `4.5` | 快照缺失/过旧时实时探测的超时秒数，范围 1–10 |
| `protocol` | `765` | 握手协议版本 |
| `icon` | `1` | 设为 `0` 不返回 base64 图标 |
| `history` | `0` | 设为 `1` 时附带在线人数历史（`range` 支持 `1h` / `2h` / `4h` / `24h`，默认 `24h`） |
| `range` | `24h` | `history=1` 时的时间范围：`1h` / `2h` / `4h` / `24h` |

```json
{
  "ok": true,
  "online": true,
  "address": "xcon.top",
  "host": "xcon.top",
  "port": 25565,
  "srv": null,
  "checkedAt": "2026-12-26T13:45:12.000Z",
  "expiresAt": "2026-12-26T13:46:12.000Z",
  "cached": true,
  "tracked": true,
  "latencyMs": 252,
  "source": "socket",
  "version": { "name": "Velocity 1.7.2-26.3", "protocol": 765 },
  "players": { "online": 2, "max": 100, "list": [] },
  "motd": {
    "clean": "Xcon我的世界服务器\n备用IP: frp-web.com:18420",
    "segments": [{ "text": "Xcon", "color": "#5555ff" }]
  },
  "icon": null,
  "images": {
    "card": "https://server.mc.ohtoai.top/api/v1/card/java/xcon.top?theme=dark",
    "compact": "https://server.mc.ohtoai.top/api/v1/card/java/xcon.top?layout=compact&theme=dark"
  },
  "error": null
}
```

离线服务器仍返回 HTTP 200 与 `online: false`、`error` 说明；参数错误返回 400；未收录/隐藏返回 404。

### SVG 状态图：`GET /api/v1/card/java/{address}`

返回与主页卡片一致的直角 SVG 状态图（默认 `720×420`，`compact` 为 `640×180`）：

![SVG 状态图](docs/api-card.png)

```text
/api/v1/card/java/xcon.top
/api/v1/card/java/xcon.top?theme=light&layout=compact
/api/v1/card/java/xcon.top?theme=dark&chart=1
/api/v1/card/java/xcon.top?chart=1&range=1h
/api/v1/card/java/xcon.top?layout=compact&chart=1&range=24h
/api/v1/card/java/xcon.top?chart=1&history=0&theme=light&title=Xcon
/api/v1/card/java/119.114.103.202:25565?theme=dark&title=测试服务器
```

`chart=1` 会把底部「近期状态」心跳条换成在线人数折线图，`range` 决定统计范围；折线图同样带无 JS 悬停提示（CSS 提示框，直接打开 / `<object>` / 内联 SVG 可见，`<img>` 静态图不可交互）：

![带人数折线图的状态卡（悬停显示人数）](docs/card-chart-tooltip.png)

紧凑布局同样支持，加上 `chart=1` 时高度从 `640×180` 变为 `640×252`：

![紧凑卡片 + 人数折线图](docs/card-compact-chart.png)

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `theme` | `dark` | `dark` / `light` |
| `layout` | `card` | `card`（完整卡片）/ `compact`（紧凑卡片） |
| `format` | `svg` | 当前仅支持 `svg`；`png` 将在后续版本提供 |
| `title` | 后台名称或地址 | 自定义标题，最长 40 字符（XML 转义） |
| `range` | `4h` | `1h` / `2h` / `4h` / `24h`；同时作用于心跳条和人数折线图 |
| `chart` | `0` | `1` 显示在线人数折线图；`card` / `compact` 都支持，且**独立于** `history` |
| `history` | `1` | 只控制心跳条：`0` 隐藏（`chart=1` 时不起作用） |
| `icon` | `1` | `0` 使用默认方块图标 |
| `timeout` / `protocol` | 同 JSON | 快照缺失/过旧时的实时探测参数 |

参数可以自由组合，例如：

| 组合 | 结果 |
| --- | --- |
| `layout=compact&chart=1` | 紧凑卡片 + 折线图 |
| `chart=1&history=0` | 只显示折线图，不显示心跳条 |
| `chart=1&range=1h` | 折线图只统计最近 1 小时 |
| `range=24h`（不带 chart） | 心跳条覆盖最近 24 小时 |
| `theme=light&layout=compact&chart=1&range=24h&title=Xcon` | 全部参数叠加 |

> `chart=1` 用的是历史样本里的 `players`；功能上线前的旧样本没有人数，会显示为断点。JSON 里的 `images.cardChart` 也给出了这个链接。

缓存与额度：

- 快照写入 Cache API：在线 60 秒、离线 30 秒；同一地址的 JSON 与不同主题/布局 SVG 共用同一份快照。
- 渲染后的 SVG 按 `渲染器版本 + 布局/主题/标题/参数 + checkedAt` 缓存 60 秒；命中缓存不再探测、不读 D1、不重新渲染。
- `ETag` 由快照与渲染参数生成，`If-None-Match` 命中时直接 `304`，不渲染图片；`HEAD` 不生成响应体。
- 公开 API **不写 D1**：已收录服务器优先读取 D1 快照（缺失或超过 15 分钟时才实时探测一次并只写入 Cache API）；图片中的检测时间使用固定的北京时间，避免相对时间变化导致缓存失效。
- Cache API 命中仍会执行一次 Worker（计 1 次请求），但省掉了探测、D1 读取和 SVG 渲染 CPU。
- 同一 isolate 内对相同快照/图片 key 的并发请求会合并为一次。
- 首页服务器卡片和后台列表都提供「SVG / 复制 SVG」按钮，可在浏览器中直接复制对应服务器的完整 SVG 链接（默认 `?theme=dark`）；后台隐藏的服务器需先开启公开展示才能复制使用。

### 在线人数历史：`GET /api/v1/history/java/{address}`

![在线人数曲线](docs/chart.png)

```text
/api/v1/history/java/xcon.top
/api/v1/history/java/xcon.top?range=1h
/api/v1/history/java/xcon.top?range=4h
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `range` | `24h` | `1h` / `2h` / `4h` / `24h`；非法值返回 400 |

返回示例：

```json
{
  "ok": true,
  "address": "xcon.top",
  "host": "xcon.top",
  "port": 25565,
  "name": "Xcon 服务器",
  "checkedAt": "2026-12-31T14:51:40.357Z",
  "playersMax": 100,
  "range": "4h",
  "rangeSeconds": 14400,
  "from": "2026-12-31T10:51:40.357Z",
  "to": "2026-12-31T14:51:40.357Z",
  "points": [
    { "t": 1798714286331, "online": true, "players": 14, "latencyMs": 32 }
  ],
  "summary": {
    "samples": 48,
    "uptime": 0.98,
    "peakPlayers": 16,
    "averagePlayers": 13,
    "currentPlayers": 14
  }
}
```

- `t` 为 Unix 毫秒时间戳；`players` 离线时为 `0`，未知为 `null`（曲线会断开）。
- 数据由 Cron 每 5 分钟写入一条：`1h` 最多 12 个点、`2h` 24 个、`4h` 48 个、`24h` 288 个。
- 只读取 D1 中已收录且公开展示服务器的历史，不触发实时探测、不写 D1；`Cache-Control: public, max-age=60` + `ETag`/`304`。
- 首页卡片的「人数」面板调用同一接口（按需加载，前端缓存 90 秒），未收录 / 隐藏返回 404 `SERVER_NOT_TRACKED`。
- 响应里的 `images.chart` 指向同一时间的服务端 SVG 曲线图（见下）。

### 人数曲线 SVG：`GET /api/v1/chart/java/{address}`

![人数曲线 SVG（悬停显示人数）](docs/chart-tooltip.png)

服务端渲染的 SVG 曲线图，可直接用于 `<img>`、Markdown 或论坛嵌入：

```text
/api/v1/chart/java/xcon.top
/api/v1/chart/java/xcon.top?range=1h
/api/v1/chart/java/xcon.top?range=4h&theme=light
/api/v1/chart/java/xcon.top?range=24h&title=Xcon
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `range` | `24h` | `1h` / `2h` / `4h` / `24h`；非法值返回 400 |
| `theme` | `dark` | `dark` / `light` |
| `title` | 后台名称或地址 | 自定义标题，最长 40 字符（XML 转义） |
| `format` | `svg` | 当前仅支持 `svg` |

- 尺寸 `720×340`，与卡片同一套直角配色；包含标题、地址与范围、容量、Y 轴人数刻度、时间刻度、峰值 / 平均 / 当前 / 在线率。
- 未知人数的点会断开曲线；离线点画成 0（小尺寸范围时用红色数据点标出）。
- **无 JS 悬停提示**：按时间列生成透明命中区，命中区里用 CSS `:hover` 显示一个 SVG 内部绘制的提示框（`HH:mm · N 人` / `（离线）` / `人数未知`），同时保留原生 `<title>` 作为无障碍文本。24h 的 288 个点会合并成最多 90 列，鼠标停在任意一列都能看到该列最新样本。
- Chrome 出于安全设计**不会**在独立 SVG 文档（直接打开 URL）或 `<object>` 里显示原生 `<title>` 提示（[Chromium issue 41342701](https://issues.chromium.org/41342701)），因此提示框是画在 SVG 内部的，直接打开、`<object>` 嵌入、内联 SVG 都能看到；只有 `<img src="...">` 因为是静态图片无法交互。
- 该接口的 CSP 针对 `/api/v1/chart/*` 单独放开 `style-src 'unsafe-inline'`（仅用于提示框样式，SVG 内没有脚本和用户可控标记）。
- 只读取 D1 历史，不触发探测、不写 D1；渲染结果写入 Cache API（60 秒），带 `ETag`/`304` 与 `Cache-Control: public, max-age=60`。
- 首页人数面板右上角的 `SVG` 按钮会按当前范围与主题复制这张图的链接；页面内嵌的曲线图也使用同样的列命中区，悬停可看人数。

## 接口

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/health` | 公开 | 健康检查 |
| `GET` | `/api/status` | 公开 | 按排序返回公开展示的服务器与概览；状态缺失或超过 15 分钟时自动补测 |
| `GET` | `/api/status?refresh=1` | SSO 管理员 | 强制刷新状态（45 秒内重复调用复用快照）；未登录返回 401 与 `loginUrl`；无权限返回 403 |
| `GET` | `/api/v1/status/java/{address}` | 公开 | JSON 状态（仅后台已收录且公开展示的服务器） |
| `GET` | `/api/v1/card/java/{address}` | 公开 | SVG 状态图（仅后台已收录且公开展示的服务器） |
| `GET` | `/api/v1/history/java/{address}` | 公开 | 在线人数历史（`range=1h\|2h\|4h\|24h`，仅后台已收录且公开展示的服务器） |
| `GET` | `/api/v1/chart/java/{address}` | 公开 | 服务端渲染的人数曲线 SVG（`range` / `theme` / `title`，仅后台已收录且公开展示的服务器） |
| `GET` | `/api/admin/sso/session` | 公开 | 返回 SSO 配置、登录与授权状态 |
| `GET` | `/api/admin/sso/login?return_to=/admin` | 公开 | 发起 SSO 登录（state + PKCE） |
| `GET` | `/api/admin/sso/callback` | 公开 | OAuth 回调，校验后签发 `server_admin` Cookie |
| `POST` | `/api/admin/sso/logout` | 公开 | 清除本站管理会话 |
| `GET` | `/api/admin/servers` | 管理员 | 列出全部服务器（含隐藏项与状态） |
| `POST` | `/api/admin/servers/preview` | 管理员 | 读取服务器信息，返回建议名称、图标、版本、玩家与 MOTD（不写 D1） |
| `POST` | `/api/admin/servers` | 管理员 | 新增服务器（名称可留空，后端回退为地址） |
| `PUT` | `/api/admin/servers/:id` | 管理员 | 修改服务器 |
| `DELETE` | `/api/admin/servers/:id` | 管理员 | 删除服务器及其状态 |
| `POST` | `/api/admin/servers/:id/check` | 管理员 | 立即检测指定服务器并保存 |
| `POST` | `/api/admin/refresh` | 管理员 | 立即检测全部服务器 |

管理 API 需要有效的 `server_admin` Cookie，并实时向 SSO 查询 `server:admin:access` 权限。所有非 GET/HEAD/OPTIONS 的 `/api/*` 请求都会检查 `Origin` / `Sec-Fetch-Site`，跨站写请求返回 403。

## 检测机制与限制

- **仅支持 Minecraft Java Edition**。基岩版（UDP / RakNet）与 Query 协议未实现；mcsrvstat 回退同样按 Java 版查询。
- **原始 TCP 与套餐**：Workers 的 `connect()` 在本地 `wrangler dev` 与支持 TCP 出站的账号上可用。如果当前账号/套餐不允许原始 TCP，`PING_MODE=auto` 会自动回退到 mcsrvstat.us，页面仍可正常显示（状态徽标会标记「API 回退」）；回退模式没有延迟数据。
- **SRV 规则**：显式填写端口时不查 SRV；端口留空时才查 `_minecraft._tcp.<host>`。握手包仍发送原始主机名和 25565 / 显式端口，与原生客户端一致。
- **超时**：单台直连总超时默认 4.5 秒；Pong 最多等待 800 ms，不响应 Pong 时使用 Status 往返耗时作为延迟。
- **数量与并发**：最多 30 台服务器；检测并发为 4，低于 Workers 单次调用 6 个并发出站连接的限制。
- **公开 API 限制**：`/api/v1/*` 只查询后台已添加且公开展示的服务器，未收录/隐藏返回 404 且不触发探测；公开 API 不写 D1，状态图默认 SVG（PNG 后续提供），快照与渲染结果走 Cache API + ETag/304。
- **历史与刷新**：Cron 每 5 分钟检测一次；每台保留最近 288 条 `{t, ok, ms, players}` 样本（约 24 小时），卡片显示最近 48 次心跳，人数曲线可在 1h / 2h / 4h / 24h 之间切换。人数从本版本开始记录，之前的旧样本没有人数信息（曲线上显示为断点），大约 24 小时后 24h 曲线会完整。公开页参考 `dash.ohtoai.top` 的刷新方式：**页面加载时只读取一次 `/api/status`，不再定时轮询**（只每 15 秒在本地更新「刚刚 / N 分钟前」）；「刷新状态」按钮在未登录时跳转 ohtoai SSO，登录后回到 `/?refresh=1` 触发强制刷新；已登录但无 `server:admin:access` 权限时按钮禁用；强制刷新有 45 秒冷却，重复点击或 45 秒内再次刷新会复用快照。未带 `refresh=1` 的普通访问只在状态缺失或超过 `STATUS_STALE_SECONDS`（默认 15 分钟）时自动补测。
- **隐私**：`PING_MODE=auto` 或 `api` 时，目标主机名 / 端口会发送给 `api.mcsrvstat.us`；`PING_MODE=socket` 不经过第三方。
- **D1 免费额度**：每 5 分钟一次定时检测，每台每次约 1 次写入；30 台约 8,640 次/天，包含在 D1 免费日额度内。

## 安全说明

- **XSS**：MOTD 在服务端规范化为纯文本样式片段（颜色只接受 `#RRGGBB`，长度与片段数有上限）；favicon 只接受 PNG data URI 并校验 PNG 签名；前端全部通过 `textContent` 写入，CSP 为 `script-src 'self'`、`style-src 'self'`。
- **CSRF**：管理写操作校验 `Origin` / `Sec-Fetch-Site`；登录使用一次性 state Cookie + PKCE；管理 Cookie `SameSite=Lax`。
- **会话**：`server_admin` 为 HMAC-SHA256 签名的不透明 Cookie（`HttpOnly`、`Secure`、`Path=/`），有效期与 SSO 会话一致；浏览器中不保存任何 SSO token。
- **权限**：每次管理请求都会通过 Service Binding 调用 SSO `/internal/user-permission` 实时确认 `server:admin:access`（30 秒缓存），移除权限组后最多 30 秒生效。
- **SSRF / 滥用**：只有管理员能配置目标；Workers 的 TCP 出站本身禁止 localhost、私网与 Cloudflare IP；公开接口只返回已配置的服务器，不提供任意主机探测。
- **管理 Key**：无独立管理密码，必须通过 ohtoai SSO；本地 `.dev.vars` 已在 `.gitignore` 中排除。

## 参考实现与资料

本项目在协议与产品形态上参考了以下开源实现与文档：

- [Minecraft Server List Ping 协议（wiki.vg）](https://wiki.vg/Server_List_Ping) — 握手、Status、Ping/Pong 封包格式
- [Cloudflare Workers TCP sockets 文档](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/) — `cloudflare:sockets` 的 `connect()` 用法与限制
- [voxelearth/minecraft-server-list-ping-cloudflare-worker](https://github.com/voxelearth/minecraft-server-list-ping-cloudflare-worker) — Cloudflare Worker 下 DoH SRV 查询与原生封包解析思路
- [sevente17/mcserverping](https://github.com/sevente17/mcserverping) — Worker 直连 + Ping/Pong 延迟 + mcsrvstat 回退的组合方式
- [SSoggyTacoMan/ssoggy-status](https://github.com/SSoggyTacoMan/ssoggy-status) — 单 Worker 状态页、历史心跳与公开 JSON 接口的产品设计
- [jackh54/Pylon](https://github.com/jackh54/Pylon) — 游戏服务器状态页的 MOTD / 延迟 / 历史展示参考
- [mcsrvstat.us API v3](https://api.mcsrvstat.us/) — 回退状态数据来源
- 上级目录的 `sso.ohtoai.top`、`share.ohtoai.top`、`dash.ohtoai.top` — ohtoai SSO 客户端注册、无状态登录与权限校验模式
