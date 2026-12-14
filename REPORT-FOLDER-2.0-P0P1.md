# Folder 2.0 — P0 基线审计 + P1 文件与 DAV 交付报告

分支：`feat/folder-2.0-p0-p1`（基于 `origin/main` @ `5516bbb`）
执行日期：2026-12-14（loop1）

> 口径说明：方案 v0.1 中 `/dev` 路径为笔误（Roye 2026-12-14 纠正），本任务只做 `/webdav` + `/dav` 双路径，报告中不将 `/dev` 列为待办。方案与代码不符处一律以代码为准，逐项记录如下。

---

## 1. P0 审计：方案 §2 与真实代码逐项核对

| 方案条目 | 代码实况（以代码为准） | 差异结论 |
|---|---|---|
| 存储驱动清单 | `server/storage/drivers/`：r2、s3、webdav、onedrive、gdrive、memory（测试用）、factory.ts | 一致。契约在 `drivers/types.ts`：head/get/put/delete/list/move/copy/mkdir/presign*/initUpload/test + `DriverCaps` 能力声明，与方案 §7 建议的能力模型基本对应（rangeRead 表达为 `caps.range`；quota/deltaList/checksum/multipart-resume 未实现） |
| 统一驱动契约 | `StorageDriver` 接口 + caps，UI/API 已按 caps 判断（mounts 上传仅 R2 支持 multipart） | 契约存在且被遵守；方案中 checksum/quota/deltaList 属未实现，P2 范围 |
| WebDAV 路径 | `server/middleware/dav.ts` → `server/utils/webdav.ts`，`DAV_MOUNTS = ["/webdav", "/dav"]`，同一 `handleDav` 处理器、同一 Basic 认证、同一主存储文件树；无 301/302 跳转 | 双路径在本任务前已存在（S1 期落地），本次做协议/安全/事件增强。方案写的三路径含 `/dev` 为笔误，不实现 |
| WebDAV 方法 | OPTIONS/PROPFIND/GET/HEAD/PUT/MKCOL/DELETE/MOVE/COPY 已实现；原代码另有"假"PROPPATCH（返回 207 但不落盘）、"假"LOCK（发随机 token 但无任何锁状态与强制）、UNLOCK；`DAV: 1, 2` 头与 `Allow` 均宣称这些能力 | 与方案 §6.2 "不得宣称尚未实现的 DAV 能力"冲突 → 本任务移除假实现（详见 §4.3），真实 LOCK/PROPPATCH 是否按客户端需求实现留给 Roye 拍板（P2+） |
| PROPFIND href / Destination | `fileHref/toPropItem` 已按实际访问 mount 生成 href；Destination 用 `new URL(dest, base)` 解析、跨主机原先混同为 400 | 本次补：跨主机明确 502（RFC 4918 §10.4）、Destination 路径同样做穿越/编码校验、修复双重 decode（字面 `%` 文件名此前会 500） |
| Range/条件请求 | 原先 GET 忽略 Range 头却宣称 `Accept-Ranges: bytes` | 本次实现单区间 Range（206/416/Content-Range，按 `caps.range` 判断）；条件请求（If-Match/If-None-Match）未实现，未宣称 |
| sync | `server/utils/sync.ts`：KV 存任务/运行记录、90s 租约锁、20s 预算、25 文件/次、20MB/文件上限、conflict=overwrite/skip/newer、deletePolicy=keep/trash/mirror、`tickDueJobs` 由 Nitro scheduled task `sync:tick`（nuxt.config cron `* * * * *`，wrangler 侧 cron 可选）+ `POST /api/cron/sync` 触发 | 一致（方案 §8 的 D1/队列/游标/检查点均为后续阶段，当前无） |
| transfer | `server/api/transfer.post.ts`：主存储↔外部在线复制，20MB 上限，会话保护 | 一致 |
| KV/R2 绑定 | NuxtHub `hubKV` + `hubBlob`（wrangler 绑定名 KV/BLOB）；无 D1、无 Queues、无 Workflows | 一致；文件变更事件因此落在现有 KV（见 §5） |
| 测试现状 | `pnpm test` = node --import tsx --test，12 个文件，全部针对 server 层；无浏览器/E2E 测试 | 基线 66/66 绿（须先 `nuxt prepare`，CI 即此顺序）；本次新增 18 例至 84/84 |
| 部署配置 | `.github/workflows/deploy.yml`：push main → install(--ignore-scripts) → `nuxt prepare` → `pnpm test` → 用 secrets/vars 生成 wrangler.jsonc → 部署 Worker `folder`；`scripts/cf-deploy.mjs` 为本地等价脚本（Nitro 兼容补丁 + `wrangler deploy --no-bundle`）；`wrangler.example.jsonc` 仅 KV+R2，cron 注释为可选（Free 版每账号 5 个 cron 上限） | 一致 |
| 已有隐患（审计新发现） | ① `davMount/davRelPath` 无保护 decode → 非法编码（如 `/dav/%zz`）直接 500；② `db.ts` 依赖 Nitro auto-import（cleanPath/getFileType/moveBlob/copyBlob），现有测试从未覆盖 db.ts 写路径（测试基建缺口）；③ `pnpm lint` 在 main 上即失败（仓库无 eslint.config，ESLint9 要求扁平配置），CI 不跑 lint；④ `/api/user/dav.get.ts` 向已登录会话返回 DAV 明文密码（"复制地址"功能设计使然） | ①② 本次修复/补齐；③ 记录为既有问题；④ 记录，是否改为仅显示一次/脱敏留 Roye 决定 |

---

## 2. 基线（P0 时点，改动前）

| 项目 | 命令 | 结果 |
|---|---|---|
| 安装 | `pnpm install --frozen-lockfile --ignore-scripts` | 成功（4.3s，pnpm store 复用，磁盘无压力） |
| 类型准备 | `pnpm exec nuxt prepare` | 成功（注意：跳过此步直接 `pnpm test` 会使 auth-flow.test.ts 因 `~~` 别名解析失败——CI 顺序即含 prepare） |
| 测试 | `pnpm test` | **66 tests / 22 suites / 66 pass / 0 fail**（基线为绿，无既有失败需要区分） |
| 构建 | `pnpm build` | 成功（nitro cloudflare_module preset，dist 可 wrangler 部署） |
| Lint | `pnpm lint` | **失败（既有）**：仓库缺少 eslint.config，与本次改动无关 |

---

## 3. P1 交付清单

### 3.1 双路径 `/webdav` + `/dav`（同一处理器/认证/文件树，无跳转）
- `server/utils/webdav.ts`：单 `handleDav`，`DAV_MOUNTS` 双路径；PROPFIND `href`、MKCOL `Location` 均按实际访问前缀生成；MOVE/COPY `Destination` 支持绝对 URL 与路径两种形式、支持跨前缀（如从 `/dav` MOVE 到 `https://host/webdav/x.txt`），只认主机名相同的目的地。
- `nuxt.config.ts` routeRules 原已含 `/dav`、`/webdav`（ssr），无需改动；认证在 `server/middleware/dav.ts` 独立处理（Basic + 每 IP 限流），不与会话中间件耦合。

### 3.2 变更事件层（KV 最小实现）
- 新增 `server/utils/file-events.ts`：事件 = `{id(单调ULID), idempotencyKey, op, source, bucketName, path, previousPath, fileId, size, userId, createdAt, status: pending|processed|failed, attempts, processedAt, lastError}`；KV 键 `event:<id>` + 幂等索引 `idx:events:idem:<key>` + 总表 `idx:events:all`（上限 500，只淘汰已处理/失败事件，pending 永不淘汰）。
- 幂等键 = `op:bucket:path:version`（version 取记录 `id:updatedAt` 或删除时间戳）：同一逻辑写入重放不产生重复事件；真实新写入（新 updatedAt）正常产生新事件。
- 可恢复：`listPendingFileEvents()`（含 failed，最旧优先）、`markFileEventProcessed/markFileEventFailed`，可直接作为 P3 同步调度器的事件源重放。
- 覆盖入口：
  - DAV：PUT / MKCOL / DELETE / MOVE / COPY 成功后写入（source = `dav:/dav` 或 `dav:/webdav`）。
  - 网页上传（低成本接入）：`routes/upload/...` multipart complete → put 事件（source `web:upload`）。
  - 网页 API（低成本接入）：`files/[bucket]/{copy,move,delete,rename}.post` 与 `folder/[bucket]/[id].post`（新建文件/文件夹）→ 对应 op 事件（source `web:api`）。
  - 外部挂载（mounts/*）写入不接入：事件层目前只描述主存储树；外部存储变更事件需要 per-storage 游标模型，属 P2/P3（见 §8 待拍板）。
- 设计限制（如实说明）：R2/KV 无跨服务原子提交；顺序为"先写对象与元数据、成功后写事件"，若在元数据提交与事件写入之间中断则漏一条事件，当前无补偿（方案 §6.3 的 operation journal / 定期对账属 P3）；事件写入失败会让该次 DAV 请求失败（客户端重试可自愈，此时 KV 本身大概率不可用）。

### 3.3 安全项（方案 §6.2 逐项）
见 §6 核对表。本次落地：非法编码 400、路径段穿越/NUL 拒绝、跨主机 Destination 502、PUT 100MB 上限（413，与 Workers 平台请求体上限对齐）、双 decode 修复、能力头诚实化。

---

## 4. 实测结果（命令 + 数字）

全部在本工作树真实执行：

| 验证 | 命令 | 结果 |
|---|---|---|
| 全量测试（含基线 12 文件 + 新增 2 文件） | `pnpm exec nuxt prepare && pnpm test` | **84 tests / 24 suites / 84 pass / 0 fail**（基线 66 全保留无回归，新增 18：file-events 5 + dav-acceptance 13） |
| 构建 | `pnpm build` | 成功 |

新增集成测试 `server/utils/dav-acceptance.test.ts`（MemoryKv + MemoryDriver，真实跑 `handleDav`）覆盖：
- OPTIONS 双路径一致：200，`DAV: 1`，Allow 不含 LOCK/PROPPATCH；
- 未认证 401 + `WWW-Authenticate: Basic`；同一 IP 5 次坏凭据后 429（正确凭据也被拒）；
- PUT `/dav/普通测试/a b.txt`（中文目录 + 编码空格）→ 201；PUT `/webdav/文档.txt`（中文文件名）→ 201；
- 一路写入另一路可见：`/webdav` GET 读到经 `/dav` 写入的同一文件、反之亦然；
- PROPFIND href 前缀正确：访问 `/dav` 只出 `/dav/...` href、访问 `/webdav` 只出 `/webdav/...` href（含中文/空格的百分号编码与文件夹尾斜杠）；
- MOVE 跨前缀（`/dav` → `https://host/webdav/文档2.txt`）→ 201 且源消失；COPY 路径形式 Destination 跨前缀 → 201 源保留；
- MKCOL 201 + `Location` 前缀正确；DELETE 经另一前缀生效；
- 全程无 301/302（所有断言为直接状态码）；
- Range：`bytes=0-2` → 206 + `Content-Range: bytes 0-2/12` + 精确 3 字节；`bytes=-4` 后缀区间 → 206；`bytes=999-` → 416 + `Content-Range: bytes */12`；
- 安全：`%2e%2e` 穿越不越出桶（URL 层归一化兜底 + `assertSafeRelPath` 单元断言拒绝原始 `..`/`.`/NUL 段）；`/dav/%zz` → 400（不再 500）；跨主机 Destination → 502；超大 content-length → 413；LOCK/PROPPATCH → 405；
- 事件：上述 DAV 写操作各自产生 pending 事件（put/mkdir/delete/move/copy，source 携带具体 mount，previousPath、size 正确，全部带幂等键）。

`server/utils/file-events.test.ts` 覆盖：幂等键生成、同逻辑写入重放去重（单一事件）、不同 version 双事件、pending 最旧优先列出、processed/failed 状态机（failed 仍可重放）、超上限只淘汰已处理事件且 pending 保留。

---

## 5. 变更事件设计与限制（摘要）

- 载体：现有 KV（hubKV），无新建任何 Cloudflare 资源；无 D1/Queues 依赖，不阻塞"是否引入 D1/Queues"的后续决策。
- 顺序：事件 id 用 ulidx 单调工厂，同进程内严格有序；跨 Worker isolate 同毫秒碰撞概率极低，事件主要供 P3 调度器做"至少一次"消费，消费端须按幂等键去重（接口已提供）。
- 限制 1：元数据成功、事件写入前中断 → 漏一条事件（无对账，P3 补）。
- 限制 2：MOVE/COPY 文件夹产生文件夹级单事件，不含每个子孙的事件（消费者可按前缀扫描补齐）。
- 限制 3：外部挂载存储的写入不产生事件（超出主存储树模型）。
- 限制 4：网页端"发布/收藏/可见性"等纯元数据操作不产生事件（不影响文件内容同步）。

## 6. 安全项核对表（方案 §6.2）

| 项 | 状态 | 说明 |
|---|---|---|
| 路径穿越 | 已防（双层） | URL 构造层归一化 dot-segment（h3/URL 标准行为）+ `assertSafeRelPath` 拒绝 `..`/`.`/NUL 段（含 Destination），实测穿越 PUT 不越出桶 |
| 非法编码 | 已修 | `safeDecode`：decode 失败 → 400（原为 500）；并修复双重 decode 导致字面 `%` 文件名 500 的问题 |
| XML 外部实体（XXE） | 不适用（当前） | 服务端不解析任何 DAV 请求 XML 体（PROPFIND 体被忽略、PROPPATCH 已移除）；若 P2 实现属性解析，必须禁外部实体——已列为实现前置条件 |
| 跨主机 Destination | 已防 | 明确 502 + 独立错误信息（原先与"缺 Destination"混为 400） |
| 凭据不入日志/URL | 核对通过 | grep 全 server 无凭据打印；Basic 头仅内存解析；限流键只存 IP；注意：`/api/user/dav.get.ts` 向已登录会话返回 DAV 明文密码（既有设计，用于"复制地址"，报告提请 Roye 决定是否收敛） |
| 认证暴力尝试 | 已防（沿用+实测） | 每 IP 5 次/15 分钟（KV），第 5 次失败即 429，正确凭据在限流期内也被拒；DAV 密码支持 sha256 哈希存储（新测试用哈希路径） |
| 过大请求 | 已防（DAV PUT） | 声明 content-length > 100MB → 413（读前拦截）；实际 body 超限同样 413（覆盖无 content-length 的 chunked）；与 Workers 平台请求体上限一致。网页上传走分片（既有） |
| 能力诚实化 | 已做 | `DAV: 1`（原 `1, 2`）；Allow 去掉 PROPPATCH/LOCK/UNLOCK；PROPFIND 不再输出 `supportedlock`；LOCK/UNLOCK/PROPPATCH → 405。**注意：真实依赖 LOCK 的客户端（Windows WebDAV 重定向器、部分 Office 版本）可能无法写入——是否实现真实 LOCK（KV 锁状态）请 Roye 按实际客户端需求拍板** |
| Range 诚实化 | 已做 | 原先宣称 `Accept-Ranges: bytes` 但忽略 Range 头；现实现单区间 206/416，按驱动 `caps.range` 降级 |
| HTTPS/Basic | 沿用 | Basic over HTTPS；生产建议确认路由已强制 HTTPS（Cloudflare 自定义域默认，属部署配置，非代码） |
| SSRF（外部驱动） | 范围外 | 属 P2 驱动/连接管理审计项（方案 §7），本次未改动外部驱动代码 |

## 7. 合并与部署前置清单（只读核查）

- 部署触发：`.github/workflows/deploy.yml` 仅 push `main` 部署；本分支 push 不触发部署。默认不合 main、不开 PR（按任务要求）。
- 部署目标账号：仓库 Actions **变量** `CLOUDFLARE_ACCOUNT_ID=22788d96116325ff531105e98c23bc95`（只读 API 读取，即 deploy.yml 实际使用的账号）。KV namespace ID / R2 bucket 名在 secrets 中，值不可读（预期行为）。
- wrangler 本地未登录（`wrangler whoami` 未认证）→ **Cloudflare 侧配额无法只读核实**：
  - Workers Free 每账号 5 个 cron 触发器：仓库已把 cron 声明改为可选（`CLOUDFLARE_CRON` 变量控制，且 Actions 变量列表中未配置 cron 值——当前部署不带 cron，无新增触发器）。配额是否 5/5 满：**未核实**（brief 已知 OnWarp 5/5 满；若同账号则 folder 的 `* * * * *` 需要占用 1 个，merge 前必须确认有余额或改用 `POST /api/cron/sync` 外部触发）。
  - D1 配额：**未核实**（本任务未用 D1，不构成阻塞；P3 前必须核实）。
  - Queues/Workflows：**未核实**（本任务未用）。
- 迁移/兼容：本分支无 schema 破坏性变更；新增 KV 键（`event:*`、`idx:events:*`）为纯增量，旧数据不动，回滚 = revert 分支即可。
- merge 前置动作（建议）： Roye 确认 LOCK 移除不影响现役客户端（见 §6）；确认 cron 触发器配额；跑一次 `pnpm test && pnpm build`（CI 亦会跑）。

## 8. P2–P5 建议顺序与待 Roye 拍板项

建议顺序（依赖驱动）：
1. **P2 存储**：驱动能力补齐（quota/checksum/deltaList 可选）+ 连接管理安全审计（SSRF、凭据脱敏、AES-GCM 轮换）+ 契约测试扩展；顺手决定外部挂载是否暴露进 DAV。
2. **P3 同步**：事件消费端（`listPendingFileEvents` 驱动的调度器改造）+ D1/Queues 决策 + operation journal/对账 + 检查点。事件层接口已按此设计预留。
3. **P4 UI**：同步任务/传输中心/活动记录页面（消费 P3 数据）。
4. **P5 发布**：迁移演练、兼容矩阵（重点跑 Windows/macOS/Linux 客户端对双路径 + 无 LOCK 的行为）、回滚演练。

待 Roye 拍板：
- Queues vs Workflows vs 纯 KV 轮询（P3 执行层；受 Free 套餐与 OnWarp 配额影响）。
- 是否引入 D1（配额已知接近上限；事件/任务表迁 D1 的收益 vs 迁移成本）。
- cron 配额：`sync:tick` 每分钟 cron 是否保留（占用 5 个配额之一）或改外部 cron 调 `/api/cron/sync`。
- WebDAV 是否暴露外部挂载（当前仅主存储，符合方案默认）。
- 真实 LOCK（class 2）是否按客户端需求实现；`/api/user/dav` 返回明文 DAV 密码是否收敛。
- DAV 启停开关（方案 §6.2 提到"启停"，当前仅设置/轮换密码，无停用开关）——低成本可补，未在本期范围。

DONE
