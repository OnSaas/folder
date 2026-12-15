# Folder 单击进入 + 移动端工具栏优化

分支 `task/click-open-toolbar`，基于 `e421a15`（origin/main）。本地验证使用本地构建与本机 Wrangler 本地绑定（`.wrangler` 本地状态），没有动生产 KV，没有合 main，没有部署。

> 后续已 rebase 到最新 `origin/main`（`79de100`，OpenList 存储驱动已合并）。冲突仅在 `package.json` 的 `test` 脚本，已同时保留 `file-click.test.ts`、`file-list.test.ts` 与 `openlist.test.ts`；i18n 文案自动合并，OpenList 驱动/设置与点击进入、移动端工具栏、单菜单、小条 toast 均保留。Rebase 后 `pnpm test` 185 项全部通过，`pnpm build` 通过。

## 任务一：单击进入与选中

- 网格、列表、移动端一致：单击卡片/行直接进入。文件夹进入目录；文件打开预览。
- 选中改为点名字区域（网格卡片和列表行都改为可聚焦的 `<button data-file-name>`），或三点菜单/右键菜单里的「选中 / 取消选中」。
- 多选模式下（已有选中项）单击卡片仍是切换选中，不进入；清空选中后恢复单击进入。
- 回收站条目仍保持选中逻辑，不会进入已删除目录。
- 外部存储浏览同样改为单击打开；名字区域和菜单都可以选中，多选模式下单击切换选中，底部有选中计数和清除按钮。
- 键盘可达性保留：原有的 Enter/F2/Delete/Backspace/⌘A 快捷键不变；名字区域现在是真实的按钮，可 Tab 聚焦并用 Enter/Space 触发选中。右键菜单行为不变。

行为矩阵：

| 场景 | 未选中时单击卡片/行 | 未选中时点名字 | 多选模式单击卡片/行 | 三点/右键菜单 |
| --- | --- | --- | --- | --- |
| 主存储文件夹 | 进入目录 | 选中该文件夹 | 切换选中 | 选中/取消选中、打开等 |
| 主存储文件 | 打开预览 | 选中该文件 | 切换选中 | 选中/取消选中、打开等 |
| 回收站条目 | 选中 | 选中 | 切换选中 | 恢复（保持原样） |
| 外部存储文件夹 | 进入挂载目录 | 选中该文件夹 | 切换选中 | 选中/取消选中 |
| 外部存储文件 | 新标签打开 | 选中该文件 | 切换选中 | 选中/取消选中 |
| 键盘 | Enter 打开已选中的唯一项 | 按钮聚焦后可触发选中 | 不变 | 菜单键盘操作不变 |

## 任务二：移动端工具栏

- 390px 下标题字号从 22px 收敛为 18px，长目录名单行截断并带 `title`。
- 工具栏按两行排布：第一行为排序（排序按钮 36px + 下拉宽度收敛为 112px）、筛选、视图；第二行为等宽的「新建」和完整主按钮「上传」。
- 上传不再拆成图标块 + 橙色块拼接，改为单个主按钮 + 下拉菜单选择「上传 / 文件夹」。
- 所有工具栏控件在移动端统一 36px 高，桌面端统一 32px 高，等高手感一致；桌面端仍保持原单行布局。
- 外部存储工具栏的视图、新建文件夹、上传按钮同样统一高度，390px 无横向溢出。

实测 390px 工具栏控件位置与尺寸（浅/深一致）：

| 控件 | x | y | 宽 | 高 |
| --- | --- | --- | --- | --- |
| 排序 | 16 | 140 | 36 | 36 |
| 排序下拉 | 51 | 140 | 112 | 36 |
| 筛选 | 294 | 140 | 36 | 36 |
| 视图 | 338 | 140 | 36 | 36 |
| 新建 | 16 | 184 | 175 | 36 |
| 上传 | 199 | 184 | 175 | 36 |

`document.documentElement.scrollWidth === innerWidth`（390 与 1280 均无横向溢出）。桌面端顶部工具按钮高度统一 32px。

## 追加任务三：菜单堆叠修复、toast 收敛与列表去重

- 菜单只保留一份：新增共享状态 `useActiveMenu`（`active-file-menu`）和受控上下文菜单包装 `AppContextMenu` / `AppContextMenuState`，每个文件行/卡片的三点下拉与右键菜单、底部批量菜单、外部存储菜单都绑定唯一菜单 id。打开任意菜单会关闭之前打开的菜单；点任意空白处、Esc、路由切换都会关闭当前菜单，不再残留多层菜单。菜单内容只渲染一次，「移到回收站」只出现一项。
- toast 改为小条且不堆叠：新增本地 `useToast` 与 `AppToast`，关闭 Nuxt UI 默认大 toast（`UApp :toaster="null"`）并移除旧的 `toast-single` 插件。新 toast 为底部居中 36px 高的胶囊小条（标题 + 颜色点 + 小关闭按钮），同一时间最多一条；相同标题/颜色/描述会合并到当前条并重置 3 秒消失计时。删除了调用处的多余 `toast.clear()`，同类提示（如连续「已移到回收站」）合并为一条。
- 列表显示层去重：新增 `app/utils/file-list.ts` 的 `dedupeFiles`，在 `useFiles` 合并分页结果时按 id 去重，非回收站列表再按 `path` 去重（回收站只按 id，保留同路径多条删除记录）。只改前端显示逻辑，没有修改服务端、KV 数据或生产数据。本地注入两条同名同路径 FlClash 记录后页面只显示一行。

## 改动文件

- `app/utils/file-click.ts`、`app/utils/file-click.test.ts`：单击动作判定与测试。
- `app/components/File.vue`：单击进入、名字按钮选中、多选模式切换选中、三点菜单接入单实例状态。
- `app/components/FileMenu.vue`、`app/components/AppContextMenu.vue`、`app/components/AppContextMenuState.vue`：受控菜单包装与共享菜单状态。
- `app/composables/useActiveMenu.ts`、`app/plugins/active-menu.client.ts`：全局唯一菜单状态与路由切换关闭。
- `app/components/App/Footer.vue`、`app/components/MountFile.vue`：批量菜单与外部存储菜单接入单实例状态。
- `app/composables/useFileActionsMenu.ts`、`app/utils/file-menu.ts`：菜单新增「选中 / 取消选中」。
- `app/composables/useSelected.ts`：路由切到挂载路径时重置选中。
- `app/composables/useToast.ts`、`app/components/AppToast.vue`、`app/app.vue`：小条合并 toast；删除 `app/plugins/toast-single.client.ts`。
- `app/composables/useFileActions.ts`、`app/components/App/Files.vue`：去掉清空再添加，支持同类 toast 合并。
- `app/utils/file-list.ts`、`app/utils/file-list.test.ts`、`app/composables/useFiles.ts`：显示层列表去重与测试。
- `app/pages/mount/[...slug].vue`：外部存储单击打开、名字/菜单选中、多选模式与选中栏。
- `app/components/App/Files.vue`、`app/components/App/Main.vue`：移动端两行工具栏与标题收敛/截断。
- `app/components/SortFiles.vue`、`app/components/Filter.vue`、`app/components/NewFile.vue`、`app/components/ToggleButton.vue`：控件等高等宽调整、排序下拉收敛。
- `app/components/Upload.vue`：完整主按钮 + 上传类型下拉。
- `i18n/locales/en.json`、`i18n/locales/zh-CN.json`：新增 `file.select` / `file.deselect` 与 `common.close`。
- `package.json`：测试脚本加入 `file-click.test.ts`、`file-list.test.ts`。
- `shots-click/`：验收截图。

## 截图

- `shots-click/toolbar-light-390.png`：390px 浅色工具栏（长目录名）。
- `shots-click/toolbar-dark-390.png`：390px 深色工具栏。
- `shots-click/grid-click-enter-1280.png`：网格单击文件夹后进入目录。
- `shots-click/multi-select-1280.png`：多选模式（名字选中 + 卡片切换选中，底部批量栏）。
- `shots-click/home-desktop-light-1280.png`：桌面首页（单行工具栏，未退化）。
- `shots-click/menu-390.png`：390px 深色列表视图，菜单只打开一份，列表项完整且仅有一个「移到回收站」。
- `shots-click/toast-390.png`：390px 深色底部小条 toast（36px 高），菜单已关闭。

## 验证

- `pnpm test`：178 项全部通过（含新增 `fileClickAction`、`dedupeFiles` 测试）。
- `pnpm build`：通过。
- 浏览器实测（Playwright + 本地 Wrangler 本地绑定）：网格单击文件夹进入；单击文件打开预览；点名字进入选中；多选模式点卡片切换选中；菜单「选中」生效；Esc 清空选中；列表模式名字选中与 Enter 打开；上传下拉菜单可打开并显示「上传 / 文件夹」。
- 追加任务三实测（390px 触屏 + 桌面右键）：连续点不同行三点菜单、连续右键、右键后点三点菜单都只保留 1 个 `[role=menu]`；点外部一次即清空菜单（0 个）；连续删除触发 toast 时始终只有 1 个 `[data-toast-bar]`，高度 36px、宽度 138px（已移到回收站）；本地注入两条重复 FlClash 文件夹记录后显示为 1 行。
- `pnpm lint` 无法运行：仓库当前缺少 `eslint.config.*`，ESLint 9 直接报找不到配置文件（既有问题，本次未改动 ESLint 配置）。

DONE
