# Folder

单用户云存储与同步中心，跑在 Cloudflare Workers 上。文件在 R2，元数据和事件在 KV，密码登录。WebDAV 挂在 `/webdav` 和 `/dav`，公开目录可以当静态站。

> 项目仍在开发中，不建议直接用于生产。见 [DISCLAIMER](DISCLAIMER.md)。

## 功能

### 文件管理

- 上传（R2 分片上传，支持大文件）、拖拽上传、新建文件夹
- 预览与下载，支持单段 Range（206 / 416）、`ETag` 与 304；外部存储路径在应用层切段，主存储交给 R2 侧的 serve
- 搜索、最近、收藏、回收站（软删除，对象移到 `.trash/`）
- 重命名、移动、复制、批量操作
- 公开目录：把文件或目录设为 public，通过 `/public/<bucket>/<path>` 匿名访问。目录下有 `index.html` 时自动返回，可当静态站

### WebDAV

- 两个入口 `/webdav` 与 `/dav`，走同一处理器
- 方法：`OPTIONS`、`GET`、`HEAD`、`PUT`、`DELETE`、`MKCOL`、`COPY`、`MOVE`、`PROPFIND`
- 只声明 DAV class 1。没有 LOCK / UNLOCK / PROPPATCH：这些请求返回 405，也不写进 `Allow`
- GET 支持 Range；PROPFIND 返回 207，`Depth: 0` 只回自身，其他值回下一层子项（不递归）
- 用独立的 WebDAV 用户名/密码做 Basic 认证，与网页登录会话分开

### 外部存储

- 四类驱动：S3 兼容（AWS / R2 / B2 / Wasabi / MinIO / OSS / COS）、WebDAV、OneDrive、Google Drive
- 每个存储挂到一个 mount 路径，出现在侧栏，可浏览和读写，也可以标为只读
- 凭据用 AES-GCM 加密后存 KV

### 备份同步

- 主存储 → 外部存储的单向同步，不做双向
- 增量 / 全量；删除策略 `keep` / `trash` / `mirror`；冲突策略 `overwrite` / `skip` / `newer`；支持排除规则
- 计划：手动、间隔、cron。由 Worker cron 触发 `sync:tick`，一次没跑完下次接着跑
- 每次运行记录统计（扫描 / 复制 / 跳过 / 删除 / 失败 / 字节）

### 文件变更事件

- 上传、建目录、重命名、移动、复制、删除成功后，向 KV 写一条事件；网页入口和 DAV 入口都会写
- 事件带幂等键（`op` + bucket + path + version），同一次逻辑写入重放不会产生重复事件
- 状态为 `pending` / `processed` / `failed`，未处理的可重放；上限 500 条，`pending` 不参与裁剪
- 目前只做记录和重放队列，没有外部消费者或 webhook

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | Nuxt 3、Nuxt UI 3、Tailwind CSS、`@nuxtjs/i18n`（en / zh-CN） |
| 服务端 | Nitro，preset `cloudflare_module`，`nuxt-auth-utils` 会话 |
| 文件 | Cloudflare R2 |
| 元数据 | Cloudflare KV（文件与目录索引、收藏、回收站、存储挂载、同步任务与运行、文件事件、列表缓存、限流计数） |

没有 D1、Queues、Durable Objects：状态都在 KV 和 R2 里。

## 部署

推到 `main` 触发 `.github/workflows/deploy.yml`，也可以在 Actions 里手动跑 **Deploy Worker**。同一 ref 只保留一次运行，新的一次会取消还在跑的那次。

流程：

1. `pnpm install --frozen-lockfile --ignore-scripts`
2. `nuxt prepare`，然后跑测试
3. 用仓库机密和变量生成 `wrangler.jsonc`（不进 git）
4. `pnpm run deploy`：`nuxt build`，补上 Nitro 的 `EventEmitter` 补丁，再从 `dist/server` 执行 `wrangler deploy --keep-vars`

`--keep-vars` 不会清掉线上已有的 Worker secret。

### 仓库机密

| 名称 | 用途 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | 部署凭证 |
| `CLOUDFLARE_ACCOUNT_ID` | 账号 ID，写入生成的 wrangler 配置 |
| `CLOUDFLARE_KV_NAMESPACE_ID` | KV 命名空间 ID，绑定名 `KV` |
| `CLOUDFLARE_R2_BUCKET_NAME` | R2 桶名，绑定名 `BLOB` |

前三项缺失时工作流会直接失败。

### 仓库变量

| 名称 | 用途 |
|---|---|
| `CLOUDFLARE_CUSTOM_DOMAIN` | 可选：绑定自定义域名，留空就不绑 |
| `CLOUDFLARE_CRON` | 可选：Worker cron 表达式（如 `* * * * *`）。Workers 免费版每账号只有 5 个 cron，配额满了别设，否则 wrangler 报 `code: 10072` 并让部署失败 |

### Worker secret

这几项放在 Cloudflare 上，不进 GitHub：

| 名称 | 用途 |
|---|---|
| `NUXT_ADMIN_PASSWORD_HASH` | 登录密码哈希，由 `pnpm run hash-password` 生成（PBKDF2-SHA256） |
| `NUXT_SESSION_PASSWORD` | 会话加密密钥，至少 32 位 |
| `NUXT_STORAGE_SECRET` | 外部凭据加密密钥，至少 32 位。不设会回退用会话密钥，换会话密钥会让已存凭据失效 |
| `NUXT_BUCKET_NAME` | 可选，桶名，默认 `files` |
| `NUXT_PUBLIC_STORAGE_LIMIT_GB` | 可选，用量条上限，默认 10 |

忘了密码就重新生成哈希并覆盖，旧会话随之失效：

```sh
pnpm run hash-password
npx wrangler secret put NUXT_ADMIN_PASSWORD_HASH
```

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

14 个测试文件，覆盖 KV 存储层、存储驱动契约与验收、S3 请求、同步计划与匹配、WebDAV 方法/路径/Range、文件事件幂等与重放、密码校验、限流、接口守卫、owner 初始化、登录流程。KV 走内存实现，不需要真实 Cloudflare 资源。

## 安全说明

- **登录**：单密码，PBKDF2-SHA256（10 万次）哈希放 Worker secret。会话 cookie 加密，并绑定密码哈希指纹，改密码后旧会话失效
- **限流**：同一 IP 15 分钟内最多 5 次认证失败，网页与 DAV 分别计数
- **外部存储凭据**：AES-GCM 256 加密后存 KV，`GET /api/storages` 只回 `hasSecret`，不回密钥。建议单独设 `NUXT_STORAGE_SECRET`
- **WebDAV 凭据**：独立用户名和密码，Basic 认证。密码按设计明文存 KV（客户端需要原文），只对已登录的所有者可见
- **DAV 输入校验**：拒绝 `..` 与空字节路径；`Destination` 指向其他主机时返回 502；`PUT` 声明或实际超过 100MB 返回 413
- **接口保护**：`/api/`、`/preview/`、`/upload/` 全部要求会话，只有 `/api/auth/login` 开放；公开目录只读，且必须是显式标记为 public 的文件或目录
- **边界**：无服务端锁、无多用户与权限体系、无双向同步；大文件和长任务受 Workers 限制，未跑完的同步在下一个 tick 继续

## 许可

本项目以 GNU AGPL v3 发布，见 [LICENSE](LICENSE)。免责声明见 [DISCLAIMER](DISCLAIMER.md)。
