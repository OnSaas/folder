# 侧栏与设置结构

日期：2026-12-14
分支：`feat/sidebar-settings`（基于 `main` @ `6c90b1e`）

## 前后对照

### 侧栏

之前：

- 文件：首页 `/`、最近 `/recent`、收藏 `/favorites`、已发布 `/published`
- 存储：固定入口「存储管理」→ `/settings#storage`，下面再列出已挂载存储（链接没有单独的当前项判断）
- 同步：同步任务 `/sync`、传输中心 `/transfers`
- 系统：回收站 `/trash`、设置 `/settings`
- `/settings` 与 `/settings#storage` 用一段特殊判断拆开高亮，挂载项本身不参与高亮

现在：

- 文件：同上四项
- 存储浏览：只列出已启用、且不是主存储的挂载，文案用存储自己的名字，链到 `/mount/{mountPath}/`。没有外部存储时这一组不出现。主存储不进这一组：`/mount/primary` 会被拒绝，若再链到 `/` 会和「首页」一起亮
- 同步：同步任务 `/sync`、传输中心 `/transfers`
- 系统：回收站 `/trash`、设置 `/settings#general`
- 侧栏不再放「存储管理」或备份设置。设置只对应一个侧栏项，页内 `#general` / `#dav` / `#storage` / `#backup` 不会再点亮第二个侧栏项。挂载用前缀匹配，`/mount/b2` 不会误亮 `/mount/b2-backup`

桌面默认展开、`localStorage` 键 `folder-aside`（`open` / `closed`）、移动默认收起，都保持上一轮的行为。

### 设置

四组不变，仍是配置，不是第二套任务台：

| 分组 | 哈希 | 内容 |
| --- | --- | --- |
| 通用 | `#general` | 语言、主题。行高 `h-14` |
| WebDAV | `#dav` | 地址仍是复制字段。说明和系统 / rclone 示例收进 ⓘ。账号一行（状态点 + 三点「编辑账号」），账号表单在弹窗里 |
| 存储 | `#storage` | 继续用 `StorageManager`：列表、状态点、三点菜单、添加/编辑弹窗 |
| 备份 | `#backup` | 只保留一份默认策略。一行「默认策略」加摘要，三点打开弹窗 |

面包屑是「设置 / 当前分组」。文档标题仍是「设置 · Folder」；没有页面标题时是「Folder」。

### 备份和同步任务为什么只留一处

原先「设置 → 备份」的哈希是 `#sync`，里面挂的就是 `SyncManager`，并且 `settings` 为真：只显示源是主存储、模式不是 transfer 的任务。侧栏「同步任务」显示全部任务。同一批同步任务能在两处改。

这次把任务列表收进侧栏「同步任务」（`/sync`，`SyncManager` 不再按设置页过滤）。设置里的备份只读写一条 KV：`settings:backup-defaults`（`GET`/`PUT /api/user/backup-defaults`）。字段是模式（增量/全量，不含传输）、删除策略、冲突、排除、计划（手动 / 间隔 / cron）。新建任务时表单套用这条默认；编辑已有任务不覆盖。文件菜单里的「创建同步任务」（`/sync?create=1`）仍可用，路径参数在默认策略之后填上。

没有单独的 `/storages` 或 `/backup` 路由。删掉的侧栏目标只是设置页哈希。`#storage` 仍是设置里的存储分组。旧的 `#sync` 不再保留，不匹配的哈希回到通用。按口径不做旧书签兼容。

## 验证

- `pnpm test`：148 通过，0 失败（基线 141；新增侧栏高亮 3 条、备份默认 4 条）。
- `pnpm build`：成功。
- 本地 `pnpm dev`（127.0.0.1:4791，仅本地测试口令，写入的是本机 `.data/hub`）。浏览器核对了：侧栏只有一个当前项、没有「存储管理」、Archive 进 `/mount/archive/`、四组设置各有一个当前分组、备份页是默认策略而不是任务列表、新建同步任务的模式带上已保存的「全量」、标题为「设置 · Folder」、桌面收起后刷新仍收起、390px 无横向溢出。语言选择在 390px 不再把「简体中文」截成「简...」。

截图（工作树外）：

- `/tmp/folder-sidebar-settings/sidebar-light.png`
- `/tmp/folder-sidebar-settings/settings-general-light.png`
- `/tmp/folder-sidebar-settings/settings-dav-light.png`
- `/tmp/folder-sidebar-settings/settings-storage-light.png`
- `/tmp/folder-sidebar-settings/settings-backup-light.png`
- `/tmp/folder-sidebar-settings/sidebar-dark.png`
- `/tmp/folder-sidebar-settings/settings-general-dark.png`
- `/tmp/folder-sidebar-settings/settings-dav-dark.png`
- `/tmp/folder-sidebar-settings/settings-storage-dark.png`
- `/tmp/folder-sidebar-settings/settings-backup-dark.png`
- `/tmp/folder-sidebar-settings/sidebar-mobile-390.png`
- `/tmp/folder-sidebar-settings/settings-general-mobile-390.png`
- `/tmp/folder-sidebar-settings/settings-dav-mobile-390.png`
- `/tmp/folder-sidebar-settings/settings-storage-mobile-390.png`
- `/tmp/folder-sidebar-settings/settings-backup-mobile-390.png`
- `/tmp/folder-sidebar-settings/sidebar-mobile-dark-390.png`
- `/tmp/folder-sidebar-settings/settings-general-mobile-dark-390.png`
- `/tmp/folder-sidebar-settings/settings-dav-mobile-dark-390.png`
- `/tmp/folder-sidebar-settings/settings-storage-mobile-dark-390.png`
- `/tmp/folder-sidebar-settings/settings-backup-mobile-dark-390.png`

未合 `main`，未部署。

DONE
