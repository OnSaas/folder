# Folder FinTrack 布局报告

基线为 fetch 后的 `origin/main`，提交 `00d1fa37dad0ab4751da1906826fa749edfd9312`。在 `/data/workspace/folder-fintrack` 的 `task/fintrack-layout` 上执行。安装前可用空间约 2.5 GB，`pnpm install --frozen-lockfile` 完成，未清理其他项目或依赖缓存。

## 页面与共享组件盘点

| 路由 | 共用实现与覆盖 |
| --- | --- |
| `/`、`/recent`、`/favorites`、`/trash` | `AppFiles`、`AppFilesToolbar`、`AppView`、`File`、`FileCaption`、`FileSkeleton`、`EmptyState`。涵盖列表、卡片、最近使用的分组、回收站概览和初次加载。 |
| `/[id]`、`/file`、`/file/[...path]` | `AppSystemFile` 分发到 `AppFiles` 或 `AppFile`。文件夹和预览共用 `AppMain` 路径面包屑，沿用原有旧链接解析与根目录跳转。 |
| `/mount/[...slug]` | `AppMain`、`AppView`、`MountFile`、`FileCaption` 与系统文件共用格宽、表头、初次加载和路径样式。 |
| `/settings` | 通用、保留规则、自动清理、通知（Webhook、Telegram）、MCP、同步默认值和文件索引。复用现有 hash 导航，应用分区底卡、图标标签、计数与表单列。 |
| `/storage`、`/webdav-settings` | `StorageManager`、`DavSettings`，涵盖存储卡、连接地址、用户名与密码条目。 |
| `/sync`、`/transfers` | `SyncManager`、`TransferRecords`、`SyncProgress`。任务、记录各自一块底卡，原 `/transfers` 跳转继续生效。 |
| `/auth/signin` | Guest 布局、`AuthCard`、语言和共用按钮。 |
| 全局 | Default 布局、`AppHeader`、`AppAside`、`AppMain`、`AppFooter`，以及 `SectionTitle`、`EmptyState`、`ToggleButton` 和 Nuxt UI 按钮、徽章、表单、标签与下拉主题。核对了 `FolderPicker`、`SyncFolderPicker` 和现有文件操作弹窗。 |

## 规范落实

| 规范 | 实现与适用边界 |
| --- | --- |
| 侧栏 | 桌面与移动共用品牌、折叠按钮和导航，激活项用暖灰胶囊。分组有 chevron 并在浏览器记忆。可用文件夹和存储树分支缩进并带竖线，目录有真实 `count` 时才显示，含 0。挂载树复用现有浏览缓存，未访问目录和外部存储项缺少计数时留空。侧栏可滚动以容纳深路径。 |
| 标题与路径 | 系统文件和挂载子目录显示从根到当前节点的图标、灰色父链接、分隔符和当前名。一级页直接显示大标题。文件列表在有明确计数时显示单行灰色副标题。其他页面缺少独立摘要时保留标题，避免追加解释文案。 |
| 面板、列表与卡片 | 设置和操作面板为单层底卡，内层独立卡用于任务、存储和文件条目。保留细线及暖纸、橙色主题。文件两种视图共享类型、名称、值和时间。卡片有类型与可用状态、强调值、分隔线与左右对齐的日期行。宽列表延续列式阅读。固定宽卡由容器决定列数，移动窄屏卡宽收至两列；卡间 16 px，卡和面板主要使用 16–24 px 圆角。 |
| 分区与交互 | 分区图标和真实计数覆盖任务、存储、传输、保留规则、通知、MCP、WebDAV 及最近文件等有数据的区域。设置导航和运行标签有图标与胶囊状态。下拉复用向下优先、勾选靠右的现有配置，视口碰撞时仍由定位组件保证可达。 |
| 表单与移动 | 主要多字段表单宽度足够时使用左标签、右控件列。窄表单、独立字段和现有同步来源／目标复合组保留堆叠。文本按钮胶囊、图标按钮等高方形，移动命中区域保留 44 px。底部多选栏保持在安全区上方。 |
| 空状态和首帧 | 通用空状态居中。文件列表和挂载使用同一视图与同尺寸骨架；表头、卡轨、内容起点随内容容器一致。未知文件类型解析前仍使用文件详情通用占位；路径解析后才展示文件夹或预览专属布局。 |

## 本地截图和坐标

截图为 1280×900 和 390×844。基线与改后同样使用本地 Chromium、同一 API 夹具、同一页面和尺寸。浏览器拦截外部请求，旧版目录缩略图的外部图标会空白。新版的文件类型图标采用本地 Lucide。

- `shots-fintrack/before/`、`shots-fintrack/after/`
- 每组含 `sidebar`、`files-list`、`files-grid`、`settings`，文件名按宽度结尾，例如 `files-list-390.png`。截图仅保留在本地。
- `scripts/test-fintrack-layout.cjs` 可重跑；启动 `pnpm dev --host 127.0.0.1 --port 8896` 后执行 `node scripts/test-fintrack-layout.cjs after`。环境提供 Playwright 和 Chromium，可通过 `NODE_PATH`、`CHROMIUM_PATH` 指定安装。基线使用同脚本的 `before` 参数和指向基线 dev server 的 `FINTRACK_ORIGIN`。

| 实测项目 | 桌面前 → 后 | 移动前 → 后 |
| --- | --- | --- |
| 侧栏选中行高 | 44 → 44 px | 44 → 44 px |
| 选中胶囊左坐标及圆角 | x 12 → 24 px，9 px → 全圆角 | x 12 → 24 px，9 px → 全圆角 |
| 首页标题左上坐标 | (248, 82.5) → (272, 88) px | (16, 72) → (16, 80) px |
| 网格卡片间距与卡宽 | 间距 12 → 16 px，卡宽 190.39 → 200 px | 间距 12 → 16 px，卡宽 169 → 171 px |
| 首条列表骨架与数据行 | 改后矩形完全一致，(273, 194)，966×56 px | 改后矩形完全一致，(17, 269)，356×56 px |

坐标脚本断言改后侧栏行高、x 坐标、全圆角、标题位置、网格间距及首条列表骨架和数据行的矩形相同。并列检查两种尺寸的侧栏、文件列表、卡片和设置截图。

## 验证与回归

- 全量 `pnpm test` 通过 672 项，包含 `app/utils/download-zip.test.ts`、`server/utils/download-list.test.ts`、文件点击、目录导航和 WebDAV 相关套件。
- `pnpm lint` 已执行。仓库缺少 ESLint 9 的 `eslint.config.*`，命令在配置发现阶段退出。
- 保留了原有点击判定、批量选择流程、选择菜单与 ZIP 下载入口。ZIP 流式下载及服务端列表实现和对应测试无变更。沿用 WebDAV 单用户名、多密码数据模型。未触碰生产数据、绑定、密钥或公开分享。
- 浏览器夹具在两种尺寸验证了列表图标选择与取消、点击名称进入、网格下半区多选与上半区打开、底部栏和多选菜单、面包屑、侧栏分组持久化、挂载文件可见及 WebDAV 用户名。同步弹窗脚本在 1280×900 中文、390×844 中文、375×700 英文均通过，也检查了向下展开和右侧勾选。ZIP 字节流由现有自动化套件覆盖。

## 提交

- `00ee69fb7346f5fa8a04ed29b2927c03674a5069` 导航、路径与文件共享布局
- `21d18b6f324e2930f00f928d2d921e896bc01e13` 设置、操作面板与控件
- `4359f1a8ff474f81f65e1209b7eac1e10e003292` 本地图标与文件类型标签
- 本报告与坐标断言脚本随最后一个提交进入分支。作者与提交者邮箱均为 `92413270+chuyiyue@users.noreply.github.com`。

未部署。验证范围为本地夹具、浏览器和测试套件。
