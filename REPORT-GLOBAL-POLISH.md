# Folder 全局打磨

分支 `feat/system-rename-blob-fix`。只改本地代码，没有合 main，没有部署，没有动生产数据。本地测试文件写在本机 `.data/hub`。

## 文案

中英目录里，面向用户的最后一句去掉了句号。搜索匹配不再带省略号。按钮改成短名词：创建、保存、副本、收藏。

中文设置里的 Endpoint、Region、Bucket、Access Key、Secret Key、Client ID、Client secret、Refresh token、Cron、GET 改成服务地址、区域、存储桶、访问密钥、私密密钥、客户端 ID、客户端密钥、刷新令牌、定时表达式。授权说明不再提 GET。

新建文件接口不再把 `file already exists` 这类英文句子直接丢给页面，改成已有的名称、路径、扩展名文案。不支持的扩展名只说「请改用文本扩展名」，不再列出内部扩展名清单。

挂载列表失败不再展示驱动的原始英文。页面写「无法列出这个挂载，请到设置检查连接」。Archive 没有写入。

## 删除和恢复

移到回收站前先确认。文案说明之后可以恢复。取消不发请求。

`POST /api/files/delete` 仍是软删除。新增 `POST /api/files/restore`：把回收站里的文件从 trash 对象搬回原路径，清掉 `deletedAt`。恢复文件夹时带上路径下的已删除子孙，并带上已删除的上级，这样条目能重新出现在目录里。原路径上已经有同名文件，或这一批里有两条相同路径，整批中止，不覆盖。

回收站可以选中条目。底栏是「恢复」，卡片上的 ⋯ 也只有恢复。在回收站按 Delete 或 Backspace 不会再删一次，提示已经在回收站、请使用恢复。

## 菜单、校验、加载

右键和卡片 ⋯ 用同一份菜单。单选时底栏保留移动、下载、副本，并加上同一份 ⋯。多选只保留移到回收站。

新建文件、重命名、创建副本、登录、WebDAV、存储、同步任务、挂载里新建文件夹，在输入时就提示名称问题。登录空密码提交会显示「请输入密码」。

搜索仍是 ⌘K。Esc 先放过已经打开的对话框，再关搜索，然后关预览、清选择、收起窄屏侧栏。全选、Delete、Backspace、菜单上的 ⌘Backspace 仍在。上传队列保留进度、取消和失败后的重试，失败文案改成「上传失败，请重试」。新的提示会清掉上一条，避免叠在一起。

列表刷新不再先把格子清空。有内容时不追加一排骨架。挂载列表的等待文案改成「加载中」。

网格卡片在这次改动后仍是同一高度。1280 浅色下 8 张卡片都是 320px。长名仍是一行省略号。

## 走查

本地 `pnpm dev`（127.0.0.1:4791）。浅色 1280、深色 1280、浅色 390。登录页另有深色 390 和空密码校验。

| 页面 | 浅色 1280 | 深色 1280 | 390 |
| --- | --- | --- | --- |
| 首页 | `screenshots-global-polish/home-light-1280.png` | `screenshots-global-polish/home-dark-1280.png` | `screenshots-global-polish/home-light-390.png` |
| 最近 | `screenshots-global-polish/recent-light-1280.png` | `screenshots-global-polish/recent-dark-1280.png` | `screenshots-global-polish/recent-light-390.png` |
| 收藏 | `screenshots-global-polish/favorites-light-1280.png` | `screenshots-global-polish/favorites-dark-1280.png` | `screenshots-global-polish/favorites-light-390.png` |
| 已发布 | `screenshots-global-polish/published-light-1280.png` | `screenshots-global-polish/published-dark-1280.png` | `screenshots-global-polish/published-light-390.png` |
| 同步任务 | `screenshots-global-polish/sync-light-1280.png` | `screenshots-global-polish/sync-dark-1280.png` | `screenshots-global-polish/sync-light-390.png` |
| 传输中心 | `screenshots-global-polish/transfers-light-1280.png` | `screenshots-global-polish/transfers-dark-1280.png` | `screenshots-global-polish/transfers-light-390.png` |
| 回收站 | `screenshots-global-polish/trash-light-1280.png` | `screenshots-global-polish/trash-dark-1280.png` | `screenshots-global-polish/trash-light-390.png` |
| 设置 / 通用 | `screenshots-global-polish/settings-general-light-1280.png` | `screenshots-global-polish/settings-general-dark-1280.png` | `screenshots-global-polish/settings-general-light-390.png` |
| 设置 / WebDAV | `screenshots-global-polish/settings-dav-light-1280.png` | `screenshots-global-polish/settings-dav-dark-1280.png` | `screenshots-global-polish/settings-dav-light-390.png` |
| 设置 / 存储 | `screenshots-global-polish/settings-storage-light-1280.png` | `screenshots-global-polish/settings-storage-dark-1280.png` | `screenshots-global-polish/settings-storage-light-390.png` |
| 设置 / 备份 | `screenshots-global-polish/settings-backup-light-1280.png` | `screenshots-global-polish/settings-backup-dark-1280.png` | `screenshots-global-polish/settings-backup-light-390.png` |
| 登录 | `screenshots-global-polish/signin-light-1280.png` | `screenshots-global-polish/signin-dark-1280.png` | `screenshots-global-polish/signin-dark-390.png` |

确认框：`screenshots-global-polish/confirm-light-1280.png`。卡片 ⋯：`screenshots-global-polish/menu-light-1280.png`。空密码：`screenshots-global-polish/signin-validation-light-1280.png`。

浏览器里走过：选中文件后确认移到回收站，取消不删除；再确认后条目出现在回收站；底栏恢复后回到首页，回收站不再有它。搜索打开后 Esc 关掉。新建文件输入 `bad/name` 立刻提示不能含斜杠。Archive 列表显示上面的连接说明，旁边仍是「没有文件」。

`pnpm test` 164 通过。`pnpm build` 通过。

## 留给产品决定

- 回收站没有彻底删除，也没有清空。现在只能恢复。
- 「打开方式 / 编辑器」仍是禁用项，编辑器还没做。
- 侧栏分组叫备份，页面标题仍是同步任务。没有改名。
- 多选不能打包下载。
- 恢复不会写同步事件。需要跟同步任务一起算的话，另定。
- 390 宽的走查是浅色。深色 390 只拍了登录页。

DONE
