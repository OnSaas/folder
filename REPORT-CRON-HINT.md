# 定时表达式 ⓘ 注释

分支 `task/cron-hint`，基于 `origin/main`。实现提交 `a44d1dbc3fa1ff01b6f64af01f0fa82d02dde2d7`（`Add cron expression info hint to sync schedule fields`）。本文件是随后的文档提交。未改 cron 解析、调度、保存逻辑或默认值；未写生产 KV。只用本地隔离样例数据。

## 改动文件

- `app/components/SyncManager.vue`：同步新建/编辑弹窗，计划选「定时」时，在 `UFormField` 的 `#hint` 槽放 `InfoHint`（复用站内既有组件，未新造）。`InfoHint` 沿用现有的 `label` prop，气泡内容用共享键 `settings.syncCronHint`，`whitespace-pre-line` 保留分行。
- `app/components/SyncDefaults.vue`：设置里也有 cron 表达式输入，加同一 `InfoHint` 与同一 `settings.syncCronHint` 键，保持一致。
- `i18n/locales/zh-CN.json`、`i18n/locales/en.json`：新增 `settings.syncCronHint`，中英同步，末尾无句号。
- `shots-cron-hint/desktop-1280.png`、`shots-cron-hint/mobile-390.png`：本地截图。

`InfoHint` 原有用法是 `AppPopover` 点击弹出，气泡 portal 到 body，`AppPopover` 给内容加 `z-50 max-h-* max-w-*`，Nuxt UI popover 内容自带 `pointer-events-auto`。弹窗 `z-index` 30，气泡 50，桌面移动共用同一组件与文案。

## 文案

中文（`settings.syncCronHint`）：

```
五段格式「分 时 日 月 周」，* 表示任意
0 3 * * * 每天 03:00
*/30 * * * * 每 30 分钟
0 9 * * 1 每周一 09:00
0 0 1 * * 每月 1 日 00:00
按下方时区执行
```

英文（`settings.syncCronHint`）：

```
Five fields: min hour day month weekday, * means any
0 3 * * * daily at 03:00
*/30 * * * * every 30 minutes
0 9 * * 1 Mondays at 09:00
0 0 1 * * 1st of month at 00:00
Runs in the timezone below
```

## 测试与构建

| 检查 | 结果 |
| --- | --- |
| `pnpm test` | 504 通过，0 失败（91 suites）。工作树 `node_modules` 为软链，先跑 `pnpm exec nuxt prepare` 生成 `.nuxt` 别名配置后运行。 |
| `pnpm build` | 通过（Nuxt 3.21.11 / Nitro 2.13.4，cloudflare_module）。原有重复导入与 `sync:tick` 警告未变。 |

## 截图与浏览器验证

- `shots-cron-hint/desktop-1280.png`：1280×900，编辑弹窗选「定时」后 ⓘ 气泡展开，cron `0 3 * * *`，时区 `Asia/Singapore`
- `shots-cron-hint/mobile-390.png`：390×844，同一弹窗与气泡展开

样例注入方式：本地 `pnpm dev --host 127.0.0.1 --port 4899`（临时本地 session 密码，未连生产），Playwright Chromium（`/usr/bin/chromium`，headless）打开 `/sync`。所有 `/api/**` 请求由 `page.route` 拦截返回内存 fixture：`/api/_auth/session`、`/api/storages`（System、OneDrive）、`/api/sync/jobs`（一个手动任务，`Nodewarden → OneDrive`）、`/api/user/sync-defaults`（`cronExpr: 0 3 * * *`、`tz: Asia/Singapore`）等；不写本地或生产 KV。操作：任务三点菜单 → 编辑 → 计划下拉选「定时」→ 时区填 `Asia/Singapore` → 点「定时」标签旁 ⓘ，气泡展开后截图。

断言：气泡文本等于对应 locale 的 `settings.syncCronHint`；气泡包围盒完全在视口内；气泡中心 `elementFromPoint` 落在气泡内（不穿透）；气泡 z-index 50 高于弹窗 30；弹窗 `scrollWidth <= clientWidth`；点击气泡内文本后气泡与弹窗保持打开。另在英文 locale 跑了同步弹窗，并在 `/settings#sync-defaults` 验证默认策略弹窗的同一 ⓘ 与同一文案通过。

## 没动

cron 解析/调度/保存逻辑、默认值、暖纸橙配色、原有图标、下拉向下弹与对号靠右均未改。

DONE
