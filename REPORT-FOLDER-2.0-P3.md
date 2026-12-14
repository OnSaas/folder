# Folder 2.0 — P3 同步引擎交付报告

分支：`feat/folder-2.0-p3`（基于 `main` @ `eacc047`）。按简报与方案 §8/§10/§13 实现 D1 + Queues 同步引擎；未合 main、未动生产数据、未使用生产凭据。测试全部为 mock 驱动 + Node 内置 SQLite 替身。

## 1. 选型与证据

### 1.1 D1（任务/运行/检查点/快照状态）

- 协调员实测免费配额 8/10，可新建 1 个；本实现只新建 `folder-sync` 一个数据库，绑定名 `SYNC_DB`。
- 迁移文件版本化在 `migrations/0001_sync.sql`（wrangler 默认 migrations 目录），部署不自动执行迁移，见 §6。
- 本地测试使用 `node:sqlite` 真跑迁移 SQL（不是手写假 DB），覆盖建表、索引、锁定、item 更新、快照 upsert。

### 1.2 Queues（执行分批 + 延迟消息自调度）

- 已装 `nitropack 2.13.4`（`pnpm-lock.yaml`）。源码证据：
  - `node_modules/nitropack/dist/presets/cloudflare/runtime/_module-handler.mjs` 的 handler 明确导出 `queue(batch, env, context)`，并调用 Nitro hook `cloudflare:queue`；同一 handler 同时导出 `fetch/scheduled/email/tail`。
  - `node_modules/nitropack/dist/presets/cloudflare/runtime/cloudflare-module.mjs` 以 `export default createHandler({...})` 输出该 handler，wrangler ES module worker 会识别其中的 `queue` 导出。
  - 构建产物 `dist/server/chunks/nitro/nitro.mjs` 中确认存在 `queue(e,a,s)` 与 `cloudflare:queue`，说明 consumer 真正打包进 Worker，而非只在源码里。
- 因此 **Nitro cloudflare_module preset 支持 queue consumer，未降级**。本项目注册 `server/plugins/sync-queue.ts`，hook `cloudflare:queue` 后交给 `server/sync/dispatch.ts` 处理，消息 ack/retry，超过 `max_retries` 进 DLQ。
- 队列资源：`folder-sync`（producer/consumer，binding `SYNC_QUEUE`）+ `folder-sync-dlq`。

### 1.3 cron

账户 cron 5/5 已满，本分支 **未新增任何 cron 触发器**；`wrangler.example.jsonc` 中示例 cron 已移除，并注明配额满。调度完全由手动、文件事件与队列延迟消息 tick 驱动。

## 2. 调度设计（无 cron）

- **手动**：`POST /api/sync/jobs/:id/run` 立即建运行；同时 `ensureTickChain` 在链断后重启 tick 链。
- **事件**：P1 的 `recordFileEvent` 新增可选观察者（`onFileEvent`），Nitro 插件在存在 D1 + Queue 时投递 `{type:"event"}`（延迟 1s）。消费端按 `bucket+path` 合并重复事件（旧事件标记 processed）、只处理最新事件，并受 10s 去抖窗口约束；处理成功才 `markFileEventProcessed`，失败 `markFileEventFailed`（可重放）。
- **tick 自调度**：每次 tick 结束按启用任务数决定是否续链；无启用任务直接清状态，不投递下一条。tick 最小间隔 300s（≥5 分钟），连续失败按 300s×2^n 退避，上限 6 小时。状态存 KV `sync:scheduler`，不新增表。
- **不双跑**：`server/utils/sync.ts` 是唯一执行器门面。存在 `SYNC_DB` 时只走 P3 D1 引擎；缺失时本地开发回退旧 KV 执行器（明确写入报告，见 §8）。旧 KV 任务通过 `sync:d1:imported:v1` 标记幂等懒导入，保留原 ID/路径，KV 原数据不动。

## 3. 数据模型（按需裁剪）

`migrations/0001_sync.sql`：

| 表 | 内容 | 关键索引 |
|---|---|---|
| `sync_jobs` | 任务配置、触发、模式、包含/排除、冲突/删除策略、重试、租约 `lock_until`、下次到期 `next_run_at` | `(enabled,next_run_at)`、`(target_storage_id,target_prefix)` |
| `sync_runs` | 运行记录、阶段、租约、分页游标、统计、最后错误 | `(job_id,started_at)`、`(status,lease_until)` |
| `transfer_items` | 文件级操作 + 执行日志 + 检查点（幂等键主键、状态、attempts、next_attempt_at） | `(run_id,status)`、`(status,next_attempt_at)`、`(job_id,source_path)` |
| `sync_snapshots` | 每个任务+源路径的上次成功版本 | `(job_id,synced_at)` |

- `checkpoints` / `operation_journal` 并入 `transfer_items`：同一行即文件级检查点、重投递幂等状态和失败重试记录。
- `file_events` 不建表，继续复用 P1 的 KV 事件层。

## 4. 引擎行为

- **任务配置**：一任务一目标；源/目标存储+目录、模式（`incremental` 单向/增量、`full` 全量扫描、`transfer` 转存）、触发（手动/到期/事件）、包含与排除 glob、冲突策略（默认 `newer`，`overwrite` 必须显式）、删除默认不传播、镜像删除单独 `mirrorDeletes=true`、删除阈值 `deleteThreshold`（默认 100，0=不限）、重试次数（0–10，默认 3）、启停与 `pausedReason`。兼容旧 `/api/sync/jobs` 字段，新字段均有默认值。
- **防回写/自循环**：建任务（POST/PUT）与每次启动运行都校验：源目标存储必须不同；同目标目录重叠、反向任务互相回写、同存储目录重叠均拒绝（409）。
- **增量识别**：快照版本 = `size:mtime:etag`；增量模式在快照版本一致且目标存在时跳过。ETag 不跨平台当内容哈希：仅当源和目标驱动类型相同且都声明 `checksum` 时才比对校验和，否则以大小强制校验。
- **扫描**：主存储用文件元数据分页（offset 游标）；外部驱动用 `list(cursor)` 分页。游标持久化在 `sync_runs.cursor`，单次不把大目录全部读入内存。
- **执行**：运行记录 + 120s 可续租约；扫描生成 `transfer_items`，按 20 条一批投递 Queue；`get` 流式读取，`put` 直接传流，不整体读入内存；每文件成功后写快照。目标校验：大小强制一致，校验和可用且同驱动时比对；校验失败不推进快照、不删源。
- **幂等**：item 主键 = SHA-256(`jobId`+`sourcePath`+`sourceVersion`)；已完成 item 重投递跳过，重复 `batch` 不会重复复制。
- **重试/暂停**：429/408/5xx/网络错误指数退避（15s×2^n，上限 6h），超过任务重试次数标 failed；401/403/invalid_grant 等认证错误立即暂停任务并写 `pausedReason`，不反复敲。
- **删除/镜像**：默认 `keep` 不传播。`mirror`/`trash` 只有在 `mirrorDeletes=true` 时执行；执行前用快照 + 本次运行 wanted 集合计算候选，候选数超过阈值则整批不删并记录错误，需先调 `GET /api/sync/jobs/:id/preview` 预览。被排除/包含规则挡下的源文件也计入 wanted，避免误删。
- **转存**：`mode=transfer` 且 `deleteSource=true` 时才在目标写入并校验成功后删除源；任何校验失败源保留。
- **API**：保留现有 jobs 路由；新增 `POST /api/sync/tick`（手动驱动 tick 链）与 `GET /api/sync/jobs/:id/preview`（镜像删除预览）。

## 5. 测试与构建

- `pnpm test`：**132 tests / 132 pass / 0 fail**（基线 114 全保留 + 新增 18；运行日志显示 34 suites）。
- 新增 `server/utils/sync-p3.test.ts` 覆盖：跨驱动同步、重复批投递幂等、429 退避后成功、401 暂停不重敲、删除默认不传播、镜像删除阈值守卫与放行+预览、转存显式删源/校验失败不删源、源目标自循环与反向回写拒绝、检查点恢复不重复复制、文件事件去抖合并、KV 任务导入保留 ID/路径、队列 scan/batch 消息端到端执行与重复投递、无任务不续 tick、连续失败 tick 退避、D1 迁移真跑 SQLite 的 jobs/lock/items/snapshots 往返。
- `pnpm build`：通过（exit 0，Nitro `cloudflare_module`；产物包含 queue handler）。
- `pnpm lint` 未跑：main 分支即缺 eslint 扁平配置（P0P1 已记录），按简报不顺手大修。

## 6. 部署前置（需协调员执行）

需创建的资源：
1. D1 数据库名 `folder-sync`（绑定 `SYNC_DB`）。
2. Queue `folder-sync`（producer + consumer）与 DLQ `folder-sync-dlq`。

需配置：
3. GitHub Actions **variable** `CLOUDFLARE_D1_SYNC_ID`（可选）= 新建 D1 的 database id。`scripts/cf-deploy.mjs` 优先读该环境变量；未提供时用 `CLOUDFLARE_API_TOKEN` + account id 调 Cloudflare API 按名称 `folder-sync` 查找。仍找不到则部署失败并提示，除非显式 `CLOUDFLARE_ALLOW_LEGACY_SYNC=1`（不推荐）。
4. 不要设置 `CLOUDFLARE_CRON`（cron 5/5 已满）。
5. `scripts/cf-deploy.mjs`（`deploy.yml` 的 Deploy 步骤实际调用的 `pnpm run deploy`）写入 `d1_databases`（binding `SYNC_DB`）与 `queues`：producer binding `SYNC_QUEUE`、consumer `max_batch_size=10`、`max_batch_timeout=30`、`max_retries=5`、`dead_letter_queue=folder-sync-dlq`；本地 `wrangler.example.jsonc` 同步提供同样结构。

> 说明：本执行账号的 GitHub OAuth App 无 `workflow` scope，无法 push `.github/workflows/deploy.yml`（git push 被 GitHub 拒绝，SSH 亦无授权）。因此把同样的 D1/Queue 配置放在部署实际使用的 `scripts/cf-deploy.mjs` 中，并在 `wrangler.example.jsonc` 声明绑定；`deploy.yml` 保持 main 原样。功能等价，无需额外改 workflow；若协调员希望改回 deploy.yml 内联生成，可把上面第 3–5 条对应字段移入现有 `Write wrangler.jsonc` 步骤。

迁移命令（部署不自动跑，先执行再切流量）：

```bash
wrangler d1 migrations apply folder-sync --remote
```

回滚方式：
- 应用回滚：部署 main/revert 分支即可；D1 为新增资源，KV/R2/现有任务数据未被修改或清空。
- 调度回滚：移除 `SYNC_DB` 绑定后自动回退旧 KV 执行器；`sync:d1:imported:v1` 标记与 D1 数据保留可复查。
- 如需彻底删除，另行人工 `DROP TABLE`（未自动执行，避免误删数据）。

## 7. 已知限制

- 无 D1 的本地开发回退旧 KV 执行器：不支持转存、非主存储源、队列分批、文件检查点与镜像阈值；这类任务会返回 503，不会静默走旧逻辑。
- 队列按至少一次投递设计：并发重复 `scan` 消息可能重复 `head`，但 item 幂等，不会重复复制；游标竞争可能让同一页重扫。
- 校验和仅在源/目标驱动类型相同时比对；跨平台仅靠大小强制校验（符合“ETag 不跨平台等同内容哈希”）。
- 所有驱动 `resumeUpload=false`，无分片级断点续传；恢复粒度为文件级（已完成文件跳过、未完成文件重传）。
- 镜像删除候选列举上限 10000 个对象；阈值默认 100，超过阈值必须预览后调整阈值或人工处理。
- `sync_runs` 目前持久化最后一条错误（内存中保留当前运行最多 50 条）；完整历史错误不做长期存储。
- 事件观察者为 best-effort：插件未加载或 Queue 缺失时不投递事件消息，但 P1 事件仍可被 tick 消费重放。
- Queues 延迟消息上限 12 小时（Cloudflare 平台）；tick 退避上限 6 小时，在限制内。
- P4 UI（同步任务页/传输中心）不在本期；本期只保证 API 与执行引擎。

DONE
