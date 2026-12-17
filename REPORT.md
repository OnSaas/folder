# 定时 ⓘ 位置调整

分支 `task/cron-hint-pos`，基于 `origin/main` `6c30909`。只调整定时字段 `InfoHint` 的渲染位置，未改文案、逻辑或 i18n；未写生产 KV、未动同步任务、未动 D1。截图放在仓库外的 `/data/workspace/folder-cron-hint-pos-shots/`，未提交进仓库。

## 改动

- `app/components/SyncManager.vue`：同步新建/编辑弹窗里 cron 的 `UFormField` 去掉 `:label` prop 与 `#hint` 槽，改用 `#label` 槽：`span.inline-flex.items-center.gap-1` 内依次放 `t("settings.syncCron")` 与 `InfoHint`，气泡内容仍为 `settings.syncCronHint` 并用 `whitespace-pre-line` 保留分行。
- `app/components/SyncDefaults.vue`：设置页默认策略弹窗的同一 cron 字段做相同调整。
- 桌面与移动共用相同结构，未改其他字段、默认值、cron 解析/调度或保存逻辑。

## 测试与构建

| 检查 | 结果 |
| --- | --- |
| `pnpm exec nuxt prepare && pnpm test` | 520 通过，0 失败（95 suites） |
| `pnpm build` | 通过（Nuxt 3.21.11 / Nitro 2.13.4，cloudflare_module） |

## 本地隔离浏览器验证

本地 `pnpm dev --host 127.0.0.1 --port 4899`，临时本地 `NUXT_SESSION_PASSWORD`，所有 `/api/**` 由 Playwright `page.route` 返回内存 fixture（不写本地/生产 KV）。Chromium headless `/usr/bin/chromium`，打开 `/sync` → 任务三点菜单 → 编辑 → 计划选「定时」→ 时区 `Asia/Singapore` → 点「定时」旁 ⓘ。

- `desktop-1280.png`（1280×900）与 `mobile-390.png`（390×844）：定时文字后紧贴 ⓘ，气泡正常展开并完整位于视口内。
- 实测标签文字右缘到 ⓘ 左缘间距 `4px`（`gap-1`），标签容器 `inline-flex` 居中；英文 locale 与 `/settings#sync-defaults` 的默认策略弹窗同样通过。
- 气泡文本等于对应 locale 的 `settings.syncCronHint`；气泡中心 `elementFromPoint` 落在气泡内，z-index 高于弹窗；弹窗无横向溢出；点击气泡内部后气泡与弹窗保持打开。

DONE
