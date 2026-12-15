# Folder 单击进入 + 移动端工具栏优化

分支 `task/click-open-toolbar`，基于 `e421a15`（origin/main）。本地验证使用本地构建与本机 Wrangler 本地绑定（`.wrangler` 本地状态），没有动生产 KV，没有合 main，没有部署。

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

## 改动文件

- `app/utils/file-click.ts`、`app/utils/file-click.test.ts`：单击动作判定与测试。
- `app/components/File.vue`：单击进入、名字按钮选中、多选模式切换选中。
- `app/components/FileMenu.vue` 相关：`app/utils/file-menu.ts`、`app/composables/useFileActionsMenu.ts`：菜单新增「选中 / 取消选中」。
- `app/composables/useSelected.ts`：路由切到挂载路径时重置选中。
- `app/components/MountFile.vue`、`app/pages/mount/[...slug].vue`：外部存储单击打开、名字/菜单选中、多选模式与选中栏。
- `app/components/App/Files.vue`、`app/components/App/Main.vue`：移动端两行工具栏与标题收敛/截断。
- `app/components/SortFiles.vue`、`app/components/Filter.vue`、`app/components/NewFile.vue`、`app/components/ToggleButton.vue`：控件等高等宽调整、排序下拉收敛。
- `app/components/Upload.vue`：完整主按钮 + 上传类型下拉。
- `i18n/locales/en.json`、`i18n/locales/zh-CN.json`：新增 `file.select` / `file.deselect`。
- `package.json`：测试脚本加入 `app/utils/file-click.test.ts`。
- `shots-click/`：验收截图。

## 截图

- `shots-click/toolbar-light-390.png`：390px 浅色工具栏（长目录名）。
- `shots-click/toolbar-dark-390.png`：390px 深色工具栏。
- `shots-click/grid-click-enter-1280.png`：网格单击文件夹后进入目录。
- `shots-click/multi-select-1280.png`：多选模式（名字选中 + 卡片切换选中，底部批量栏）。
- `shots-click/home-desktop-light-1280.png`：桌面首页（单行工具栏，未退化）。

## 验证

- `pnpm test`：175 项全部通过（含新增 `fileClickAction` 测试）。
- `pnpm build`：通过。
- 浏览器实测（Playwright + 本地 Wrangler 本地绑定）：网格单击文件夹进入；单击文件打开预览；点名字进入选中；多选模式点卡片切换选中；菜单「选中」生效；Esc 清空选中；列表模式名字选中与 Enter 打开；上传下拉菜单可打开并显示「上传 / 文件夹」。
- `pnpm lint` 无法运行：仓库当前缺少 `eslint.config.*`，ESLint 9 直接报找不到配置文件（既有问题，本次未改动 ESLint 配置）。

DONE
