# 并行 UI 小修

日期：2026-12-16
分支：`task/ui-parallel-grok`
基线：`origin/main` @ `65a043d958ca30820fc994f583979fbea2b26045`（Merge pull request #13 from OnSaas/task/favicon-glyph）
实现提交：`363a4757a1c61af25b33e10dd5c6db831ca22162`（`fix(ui): flatten sidebar, menus, toasts, and dialog buttons`）

本文件是随后的文档提交。未合 `main`，未部署。验证只用本机 `.data`，没有写生产 KV。

## 五件

### 侧栏

去掉「文件」「存储」「同步」「系统」这类分区标题。三组扁平排列，组与组之间一条分隔线：

- 首页、最近、收藏
- 已启用且不是主存储的挂载。没有外部挂载时这一组不出现
- 同步、回收站、设置

名字沿用现有文案。底部用量卡仍在，它是用量说明，不是分区标题。

### Toast

`TOAST_DURATION_MS` 为 10000。`useToast` 一律用这个时长，调用方传入的 duration 不再生效。底部气泡 10 秒后消失。

### 菜单

文件和文件夹菜单按组分隔。组与组之间用菜单视口已有的分隔线：

- 打开类：打开、打开方式（仅文件）、下载
- 编辑类：选中、收藏、重命名、副本、移动
- 跨存储与同步：复制到其他存储、移动到其他存储、创建同步任务
- 保留规则：仅文件夹且提供了处理函数时单独成组
- 危险区：移到回收站单独一组

回收站里的条目是两组：恢复，以及彻底删除。挂载文件菜单同样分成打开、编辑、跨存储、删除。

### 移到回收站

成功后仍提示「已移到回收站」。列表用 `omitFileIds` 马上去掉这些条目。`useFiles` 改为 `$fetch`，操作标志全部清掉后再拉一次，避免 `useFetch` 的缓存把已删除文件留在格子里。清空回收站时当前列表直接清空。

### 按钮

默认按钮是 ghost，裸文字看起来像注释。添加存储的「下一步」改为实心主按钮，并在弹窗里右对齐。`app.config` 的 modal 页脚改为 `justify-end`，移动、重命名、副本等弹窗页脚一起靠右。同类主操作和危险操作改为 solid：确认框、存储删除、保留规则的保存与移除、同步任务的删除确认、设置里三处 WebDAV 主按钮。加载更多和筛选重置改为描边的中性按钮。

## 与另一条线可能重叠的文件

这三处只改了按钮属性，没有改业务逻辑：

- `app/pages/settings.vue`：三处 WebDAV 主按钮加上 `variant="solid"`
- `app/components/SyncManager.vue`：删除确认加上 `variant="solid"`
- `app/components/RetentionDialog.vue`：页脚右对齐；保存改为 primary solid；移除改为 error solid

暖纸橙方向、列表字段、三点菜单入口保持原样。

## 验证

`pnpm test`：252 通过，0 失败（2026-12-16 在本工作树重跑，约 9.1 秒）。新增 toast 时长 1 条、`omitFileIds` 1 条、菜单分组 2 条。

本地 `pnpm dev`（127.0.0.1:4795）。桌面 1280 与 390。登录后核对：侧栏没有「文件 / 同步 / 系统 / 存储」标题，三组链接都在；文件菜单顺序是打开、重命名、创建同步任务、移到回收站，最后一组只有回收站；添加存储「下一步」是实心橙色并靠右；移到回收站后底部出现「已移到回收站」，该文件从列表消失。

截图在本分支 `screenshots-ui-parallel/`：

- `screenshots-ui-parallel/sidebar-desktop-1280.png`
- `screenshots-ui-parallel/menu-desktop-1280.png`
- `screenshots-ui-parallel/storage-next-desktop-1280.png`
- `screenshots-ui-parallel/toast-desktop-1280.png`
- `screenshots-ui-parallel/sidebar-mobile-390.png`
- `screenshots-ui-parallel/menu-mobile-390.png`
- `screenshots-ui-parallel/storage-next-mobile-390.png`
- `screenshots-ui-parallel/toast-mobile-390.png`

未合 `main`，未部署。

DONE
