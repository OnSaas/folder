# Folder

单用户云存储与同步中心，跑在 Cloudflare Workers 上。文件在 R2，元数据和事件在 KV，密码登录。WebDAV 挂在 `/webdav` 和 `/dav`。

> 项目仍在开发中，不建议直接用于生产。见 [DISCLAIMER](DISCLAIMER.md)。

## 功能

### 文件管理

- 上传（R2 分片上传，支持大文件）、拖拽上传、新建文件夹
- 预览与下载，支持单段 Range（206 / 416）、`ETag` 与 304；外部存储路径在应用层切段，主存储交给 R2 侧的 serve
- 搜索、最近、收藏、回收站（软删除，对象移到 `.trash/`）
- 重命名、移动、复制、批量操作

### WebDAV

- 两个入口 `/webdav` 与 `/dav`，走同一处理器
- 方法：`OPTIONS`、`GET`、`HEAD`、`PUT`、`DELETE`、`MKCOL`、`COPY`、`MOVE`、`PROPFIND`
- 只声明 DAV class 1。没有 LOCK / UNLOCK / PROPPATCH：这些请求返回 405，也不写进 `Allow`
- GET 支持 Range；PROPFIND 返回 207，`Depth: 0` 只回自身，其他值回下一层子项（不递归）
- 用独立的 WebDAV 用户名/密码做 Basic 认证，与网页登录会话分开

### 外部存储

- 四类驱动：S3 兼容（AWS / R2 / B2 / Wasabi / MinIO / OSS / COS）、WebDAV、OneDrive、Google Drive
- 已启用的外部存储按名称出现在侧栏，点进去浏览该挂载。没有外部存储时侧栏不显示这一组。添加、测试和删除在设置的存储页。主存储从「首页」进入。也可以标为只读
- 凭据用 AES-GCM 加密后存 KV

### 同步

- 侧栏只有一个 **同步** 入口（`/sync`）。上半是任务列表，下半是运行和传输记录。`/transfers` 会 301 到 `/sync`。旧书签 `/settings#sync` 也会回到这一页
- 任务可选源存储、目标存储和相应路径。**设置 → 同步默认** 只保存新建任务时用的默认策略和计划，不再另列任务
- 支持单向增量、全量及传输任务。可手动运行，也可设间隔或 cron。默认保留目标端多余文件
- 从任务的三点菜单立即运行、编辑、启停、查看历史或删除任务。禁用任务会停止后续调度。运行中的任务可在同一页的运行记录里请求暂停或取消
- 凭据过期后，先在 **设置 → 存储** 更新并测试连接，再从最近一次运行的历史中重试。重试创建一次新运行，使用已完成的文件检查点
- 文件右键菜单支持跨存储复制和移动单个文件，实时传输上限为 20 MiB。目标校验后才删除源文件。在文件或目录上可预填源路径来创建同步任务
- 运行记录显示正在执行和最近结束的同步任务及即时跨存储复制和移动，以及复制文件数、已传字节、当前文件和失败原因。文件正在传输时显示不确定进度，校验完成后更新字节数
- 同步任务在当前操作结束后的检查点响应暂停或取消。暂停也会停止任务的后续调度，直至手动重试。即时移动在删除源文件前接受取消，已校验的目标副本会保留
- 进度按文件检查点更新。在途的单次上传无法被中断
- **活动记录** 显示最近的文件变更，包括两个 WebDAV 入口的上传和其他文件操作

### Telegram 机器人

- 在 Telegram 私聊 [@BotFather](https://t.me/BotFather)，用 `/newbot` 创建自己的机器人。在 Folder 的 **设置 → 通知 → Telegram** 粘贴令牌并保存。保存会为当前 HTTPS 站点注册 Webhook
- 点击 **绑定**，将显示的 `/bind <绑定码>` 发给机器人的私聊，回到 Folder 点 **刷新**。绑定码十分钟内只能使用一次。换绑成功后，原私聊失去访问权限
- 发送 `/help` 查看指令。`/status` 查看同步状态，`/sync` 查看任务编号，`/sync <名称或编号>` 启动同步，`/usage` 查看存储用量，`/search <关键词>` 搜索系统文件
- 通知默认包含同步完成和失败，可选取消事件。连续五次通知投递失败会暂停通知投递，可从设置重新启用

### 文件变更事件

- 上传、建目录、重命名、移动、复制、删除成功后写入一条事件；配置了系统 R2 时事件在隐藏前缀 `.folder/`，否则仍写 KV。网页入口和 DAV 入口都会写
- 事件带幂等键（`op` + bucket + path + version），同一次逻辑写入重放不会产生重复事件
- 状态为 `pending` / `processed` / `failed`，未处理的可重放。没有 R2 时上限 500 条，`pending` 不参与裁剪
- 同步任务可消费文件事件触发同步。没有外部 webhook

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | Nuxt 3、Nuxt UI 3、Tailwind CSS、`@nuxtjs/i18n`（en / zh-CN） |
| 服务端 | Nitro，preset `cloudflare_module`，`nuxt-auth-utils` 会话 |
| 文件 | Cloudflare R2 |
| 元数据与活动 | Cloudflare KV |
| 同步任务、运行与检查点 | 系统 R2 桶内的 `.folder/` JSON |
| 同步队列 | Cloudflare Queues（`SYNC_QUEUE`） |

## 部署

推到 `main` 触发 `.github/workflows/deploy.yml`，也可以在 Actions 里手动跑 **Deploy Worker**。同一 ref 只保留一次运行，新的一次会取消还在跑的那次。

流程：

1. `pnpm install --frozen-lockfile --ignore-scripts`
2. `nuxt prepare`，然后跑测试
3. 用仓库机密和变量生成 `wrangler.jsonc`（不进 git）
4. 若配置了 `ADMIN_PASSWORD`，派生 PBKDF2 哈希注入 `NUXT_ADMIN_PASSWORD_HASH`；留空则跳过，保留线上已有哈希
5. `pnpm run deploy`：`nuxt build`，补上 Nitro 的 `EventEmitter` 补丁，再从 `dist/server` 执行 `wrangler deploy --keep-vars`

`--keep-vars` 不会清掉线上已有的 Worker secret。

### 同步状态与队列

部署使用系统 R2 桶（绑定 `BLOB`）保存同步状态，队列名仍是 `folder-sync`，死信队列仍是 `folder-sync-dlq`。死信消费者随 Worker 一起部署。上线前先让正在运行的同步任务完成，再用 `node scripts/migrate-d1-to-r2.mjs --backup <path>` 把现有同步库抄进 `.folder/`。脚本默认只补不存在的对象。状态目录不进入文件索引，用量统计也不计入它。一次只运行一个执行器。部署脚本不会替你运行这次抄写。

### 仓库机密

| 名称 | 用途 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | 部署凭证 |
| `CLOUDFLARE_ACCOUNT_ID` | 账号 ID，写入生成的 wrangler 配置 |
| `CLOUDFLARE_KV_NAMESPACE_ID` | KV 命名空间 ID，绑定名 `KV` |
| `CLOUDFLARE_R2_BUCKET_NAME` | R2 桶名，绑定名 `BLOB` |
| `ADMIN_PASSWORD` | 可选：登录密码明文（至少 8 位），部署时派生哈希注入 `NUXT_ADMIN_PASSWORD_HASH` |

前四项为部署必需项，缺失时工作流会直接失败。`ADMIN_PASSWORD` 在仓库 **Settings → Secrets and variables → Actions → New repository secret** 中添加；添加后下次部署生效，也可以在 Actions 里手动触发 **Deploy Worker**（`workflow_dispatch`）立即生效。

未添加 `ADMIN_PASSWORD` 时，部署会跳过注入并保留线上现有的 `NUXT_ADMIN_PASSWORD_HASH`。添加后每次部署自动派生哈希并注入 `NUXT_ADMIN_PASSWORD_HASH`：改密码只需更新该机密并重新部署，旧会话随之失效；同一密码重复部署派生结果不变，已有会话保持有效。

### 仓库变量

| 名称 | 用途 |
|---|---|
| `CLOUDFLARE_CUSTOM_DOMAIN` | 可选：绑定自定义域名，留空就不绑 |
| `CLOUDFLARE_CRON` | 可选：Worker cron 表达式（如 `* * * * *`）。Workers 免费版每账号只有 5 个 cron，配额满了别设，否则 wrangler 报 `code: 10072` 并让部署失败 |

### Worker secret

这几项放在 Cloudflare 上，不进 GitHub：

| 名称 | 用途 |
|---|---|
| `NUXT_ADMIN_PASSWORD_HASH` | 登录密码哈希（PBKDF2-SHA256）。配置了仓库机密 `ADMIN_PASSWORD` 时由部署自动注入，否则用 `pnpm run hash-password` 手动生成 |
| `NUXT_SESSION_PASSWORD` | 会话加密密钥，至少 32 位 |
| `NUXT_STORAGE_SECRET` | 外部凭据加密密钥，至少 32 位。不设会回退用会话密钥，换会话密钥会让已存凭据失效 |
| `NUXT_BUCKET_NAME` | 可选，桶名，默认 `files` |
| `NUXT_PUBLIC_STORAGE_LIMIT_GB` | 可选，用量条上限，默认 10 |

未配置 `ADMIN_PASSWORD` 时，仍可手动生成哈希并覆盖作为兜底，旧会话随之失效：

```sh
pnpm run hash-password
npx wrangler secret put NUXT_ADMIN_PASSWORD_HASH
```

改登录密码时不要动 `NUXT_SESSION_PASSWORD`（它只负责会话加密，未单独设 `NUXT_STORAGE_SECRET` 时还用于加密已存外部凭据）。

## 本地开发

```sh
corepack enable
corepack prepare pnpm@9.15.9 --activate
pnpm install
cp .env.example .env
pnpm run dev
```

本机部署要先把 `wrangler.example.jsonc` 复制成 `wrangler.jsonc`，填 `account_id`、KV id、R2 桶名，再 `pnpm run deploy`。`wrangler.jsonc` 不进 git。

## 测试

```sh
pnpm test   # node --test，用 tsx 直接跑 TypeScript
pnpm lint
```

测试覆盖 KV 存储层、存储驱动契约与验收、S3 请求、同步计划与匹配、WebDAV 方法/路径/Range、文件事件幂等与重放、密码校验、限流、接口守卫、owner 初始化、登录流程。测试使用内存 KV、模拟驱动和本地 SQLite，不依赖真实 Cloudflare 资源。

## 安全说明

- **登录**：单密码，PBKDF2-SHA256（10 万次）哈希放 Worker secret。会话 cookie 加密，并绑定密码哈希指纹，改密码后旧会话失效
- **限流**：同一 IP 15 分钟内最多 5 次认证失败，网页与 DAV 分别计数
- **外部存储凭据**：AES-GCM 256 加密后存 KV，`GET /api/storages` 只回 `hasSecret`，不回密钥。建议单独设 `NUXT_STORAGE_SECRET`
- **WebDAV 凭据**：独立用户名和密码，Basic 认证。密码按设计明文存 KV（客户端需要原文），只对已登录的所有者可见
- **DAV 输入校验**：拒绝 `..` 与空字节路径；`Destination` 指向其他主机时返回 502；`PUT` 声明或实际超过 100MB 返回 413
- **接口保护**：`/api/`、`/preview/`、`/upload/` 全部要求会话，只有 `/api/auth/login` 开放
- **边界**：无服务端锁、无多用户与权限体系、无双向同步；大文件和长任务受 Workers 限制，同步扫描与文件级传输由队列推进

## 许可

本项目以 GNU AGPL v3 发布，见 [LICENSE](LICENSE)。免责声明见 [DISCLAIMER](DISCLAIMER.md)。
