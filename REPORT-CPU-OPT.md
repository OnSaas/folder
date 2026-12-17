# Folder Worker CPU 优化报告

基线为 `87901ef`，包含 `9938d27` 已交付的 run 启动去重校验、run 摘要元数据、按 ULID 选择活动记录后才读取正文，以及 autoclean 的轮询唤醒节流。以下结论来自基线代码走查、Node 本地微基准和内存 R2 的读写计数测试。线上日志中的 `cpu=10 / wall=1883ms` 只显示请求触及 CPU 上限，无法定位单个调用的耗时。实际 Worker CPU 降幅待部署后从已有指标验证。

## 热点和改动

| 路径 | 基线证据 | 改动和预期收益 |
| --- | --- | --- |
| 启动 run 和计算调度时间 | `server/sync/engine.ts:345` 校验 job 并检查路由冲突，随后同步计算下一次触发时间。旧 `nextRunAt` 每分钟都拆 cron 表达式并调用 `Intl.formatToParts`，最多 532,800 次。 | `server/utils/sync-match.ts:118` 对 UTC 及其别名按日期、匹配小时和分钟查找，保留原始时间窗、分钟边界和日期字段语义。其他时区继续按实际瞬间判定，保留 DST 跳时和重复时段的行为，并把表达式拆分移出循环。 |
| 队列 scan / transfer | `server/sync/dispatch.ts:30` 进批前列举 pending，`server/sync/engine.ts:783` 处理后再次列举。旧实现每次都遍历当前 run 的所有 item 正文并扫归档。每个入选 item 又通过全局 live item LIST 查键。扫描页最多 12 个条目，旧实现首次写每条都先 GET，且无条件找 snapshot。 | `server/sync/r2.ts:566` 按已知 runId + itemId 点读，活跃 pending 选择通过分页 LIST 的元数据筛选和排序。带完整元数据的页不需要 item 正文 GET，执行前仍直接读取选中条目核验。首次扫描用条件创建，正常每条省一次 GET，碰到既有条目进入原有 CAS 合并。仅在增量模式且目标存在时读取 snapshot。扫描和传输仍保留租约、停止检查和失败退避。 |
| 检查点和统计轮询 | 旧的 `getRun` 每次都会列举并解析该 run 的全部统计事件，即使调用方只检查状态或停止标记。`server/api/transfers/index.get.ts:6` 一次最多 hydration 100 个 run，随后每个 run 同样读取统计正文。 | `server/sync/r2.ts:186,337` 的状态读取只 GET run 文档；统计事件在同一次 PUT 写入六项数字元数据。每次聚合从列表直接求和，旧事件回退到正文，统计仍按原有追加事件模型计算。新的统计事件可从每次聚合中的一条正文 GET 降到零。 |
| 文件列表、搜索和系统盘 scan | `server/storage/file-index.ts:56` 的单个 R2 索引包含全部记录。旧缓存每 5 秒到期后重读并解析全文，重建所有映射。旧搜索和系统盘扫描在筛选前还深拷贝用户全部文件。 | 缓存到期后用原 ETag 条件 GET。索引未变时省掉正文传输、解析和映射构建。搜索只投影匹配结果，达到原上限即停止。系统盘扫描先过滤，再投影所需字段并沿用原排序和游标。文件列表仍按既有映射和排序规则返回。 |
| transfers、activity、sync/jobs 和 autoclean | `app/components/TransferRecords.vue:37` 原来同时刷新两个接口，每个可见页面最多每分钟 24 次；`SyncManager.vue:78` 每分钟最多 12 次。活动接口每次最多返回 50 条，但仍需列举用于排序的事件键。同步任务接口已有 run 元数据摘要。Autoclean 在 `server/autoclean/nudge.ts:8` 已有 5 秒 isolate 节流，并由持久化时钟约束。 | 转移记录只轮询当前标签，切换时刷新。活动及执行中的任务保持每 5 秒刷新，空闲转移记录和同步作业每 15 秒探测新任务。持续显示活动标签时预计每分钟由 24 次降至 12 次，持续显示空闲转移页时降至 4 次。保留操作后手动刷新和原有清理入口。 |
| 鉴权、WebDAV、上传和 SSR | `server/utils/webdav.ts:169,336,435` 分别读取凭据、构造 PROPFIND XML 和缓冲 PUT。每次用加密的 DAV 凭据比对密码，旧实现均重复导入 HKDF 密钥并派生 AES 密钥。浏览器认证的 PBKDF2 用于验证密码，API 中间件仍检验 session 指纹。浏览器上传走 R2 multipart，sync 文件传输已用流式读取和校验（`server/sync/engine.ts:664-691`）。页面已有 `ssr: false`（`nuxt.config.ts:39`）。 | AES-GCM 只缓存已成功派生的单个 CryptoKey，严格按当前 secret 匹配。每次仍解密并验证当前密文。主盘传输在一个批次内复用 owner 及 bucket，`server/utils/owner.ts:51` 仅在 owner 变化时写 KV。PROPFIND 可复用索引缓存。 |

## 本地微基准

使用 Node 在本机测量合成数据，文件名采用 `files/photos/<id>.jpg`，记录含路径、名称、所有者、类型、字节数和时间戳等字段。先热身 5 次，再对每种操作取 30 次均值。这里只测 JS 操作，无法直接换算 Cloudflare CPU。

| 条目 | UTF-8 JSON 字节 | parse（ms） | stringify（ms） | structuredClone（ms） |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 240,710 | 1.31 | 0.49 | 1.27 |
| 10,000 | 2,436,710 | 7.32 | 6.22 | 10.41 |
| 50,000 | 12,316,710 | 46.99 | 22.61 | 79.97 |

- 1,000 次小体积 AES-GCM 解密的平均耗时，含 HKDF 派生为 0.114 ms，复用密钥为 0.065 ms。主要收益仍来自索引、R2 正文和调度路径。
- 从 2026-01-02T00:00Z 算起，旧 UTC 日程 `0 3 * * *`、年日程 `0 0 1 1 *`、无匹配日程 `0 0 31 2 *` 的单次样本分别为 11.1、2,510.6、2,484.0 ms。新实现预热后 100 次均值分别为 0.040、0.085、0.086 ms。第一组旧值含首次初始化格式化器。
- 分页回归测试强制每页只有一个条目。四条记录中的普通 pending 和 done 无正文 GET，只有 legacy 和超长路径回退到正文；按已知 runId 读取一条只用一个 GET，不用 LIST。混合新旧统计事件只对旧事件取正文。

## 一致性、配额和剩余工作

- 文件索引延续 5 秒本地读缓存边界。该 isolate 写入成功即失效，其他 isolate 最多保留原 TTL 窗口内的旧视图。过期重验证只在对象 ETag 相同且 R2 未返回正文时重用缓存。缓存只保存已解析的快照，跨请求不共享挂起的 R2 I/O。要求最新读取的路径仍绕过缓存，写入仍用 ETag/CAS。删除、镜像安全检查和内容校验沿用原有规则。条件 GET 的语义参见 [Cloudflare R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)。
- 状态元数据和正文同次条件写入。旧格式和超长路径仍可从正文读取，既有归档查询保留。Active run 的 pending 查询只读 live 前缀，归档器只移动已结束的 run。元数据会增大 LIST 响应，有些页可能变小。失败的条件创建会多一次尝试，再执行有上限的原重试流程。正常首次写入次数未增加。
- 保持每个队列投递批 1 条消息、扫描页 12 条、传输批 2 个 item 的现有参数。进一步拆批会增加队列投递和每批的租约、run 状态与检查点读写，当前没有 Worker 实测支撑这项取舍。
- 冷索引读取及索引修改仍会解析全量 JSON，写入仍会序列化全量文档。索引分片需要迁移和多键一致性设计。系统盘扫描仍对命中集排序，pending 元数据选择仍需枚举当前 run 的键，统计聚合仍需列举该 run 的事件。非 UTC 的稀疏 cron 仍可能昂贵。活动事件键的枚举需要新的时间索引才能消除。
- WebDAV PUT 整体缓冲、PROPFIND XML 聚合及各第三方驱动的上传流兼容性留待单独验证。此分支保留现有 multipart、文件读取与 transfer 流式路径。没有重跑线上任务、写入生产数据、迁移或删除 D1/KV、改页面交互、合并 main，或执行部署。

## 验证

- `npm test` 通过 517 项（rebase 到含同步记录删除等合并的 main 后复核），失败 0。基线 504 项，新增四项覆盖：索引 ETag 未变及本地写入失效、pending 分页及旧格式/超长路径回退、检查点与混合统计事件、UTC cron 日期与分钟边界。
- `npm run build` 通过，生成 Cloudflare module 产物。构建日志仍有 Nitro `sync:tick` 注册警告，以及 auto-import、依赖和 CSS sourcemap 警告。构建和测试使用工作树已有的依赖符号链接。
