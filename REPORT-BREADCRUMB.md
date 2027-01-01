# FinTrack 面包屑回退

基线为 `origin/main` 的 `9b868df`（2026-12-31），实际工作树为 `/data/workspace/folder`。

## 删留盘点

| 元素 | 引入或历史提交 | 删留 | Git 依据 |
| --- | --- | --- | --- |
| `AppMain` 的整条面包屑，包括祖先链接、根图标、分隔符和末项的当前页名称 | `00ee69f`（2026-12-28），由 `0828857`（2026-12-28）合入 | 删除 | `git log -S ancestors -- app` 定位到该提交。对照其父提交 `00d1fa3`（2026-12-26），三处调用原本传的是 `parent`。 |
| `systemAncestors`、`mountAncestors`、`pathIcon` 及中英文 `navigation.breadcrumb` | `00ee69f`（2026-12-28） | 删除 | 该提交为面包屑增加这些接口。当前引用仅来自面包屑实现及其测试。 |
| 左箭头、上级名称、`data-parent-link` 和 `navigation.upTo` | `187dda7`（2026-12-14） | 恢复单个上级链接，保留可访问名称 | `git log -S data-parent-link -- app` 定位到引入提交，`git show 00d1fa3:app/components/App/Main.vue` 显示优化前的模板。 |
| 系统和挂载的上级解析、挂载 URL 编码 | `187dda7`（2026-12-14）、`6a4edaa`（2026-12-17）、`00ee69f`（2026-12-28） | 保留并直接用于返回链接 | `187dda7` 增加挂载上级解析，`6a4edaa` 改用系统名称路径。对照 `00d1fa3` 的三个调用点恢复返回目标，保留 `00ee69f` 提取的 `mountFolderUrl` 以逐段编码。 |
| 标题、副标题、actions 槽及挂载只读徽标 | `00d1fa3`（2026-12-26）已有标题、actions 与徽标，`00ee69f`（2026-12-28）更新标题布局并增加副标题 | 保留 | 两提交之间对 `AppMain` 和挂载页的 diff 显示标题区和路径区各自渲染。返回链接通过 `v-if` 挂载，无上级时标题上方没有路径占位。 |
| 侧栏导航和设置分区入口 | `932b3a2`、`3767f18`（2026-12-14），侧栏后来由 `57ee893`（2026-12-30）恢复平铺 | 保留 | `git show 00d1fa3:app/pages/settings.vue` 可见设置分区导航。侧栏和设置入口用于切换页面或分区。 |
| 同步文件夹选择器和任务展开图标 | `ea2c249`（2026-12-16）、`dc908a9`（2026-12-17） | 保留 | `git log -S 'lucide:chevron-right'` 显示它们用于同步目录选择和任务展开。 |
| 文件夹 API 的 `getBreadcrumb` 和 `FolderBreadcrumb` 类型 | API 可追溯到 `932b3a2`（2026-12-14），类型可追溯到 `ff2ea7c`（2026-09-10） | 保留 | 这些匹配位于服务端和共享类型。当前前端页面没有用它们渲染路径导航。 |

全仓复查了 `breadcrumb`、`ancestors`、路径链、`<nav>`、`aria-current` 和右箭头的用法。当前代码的路径相关匹配仅见于布局脚本的反向断言、服务端数据和注释。设置、存储、WebDAV、同步、回收站和最近使用页没有第二处面包屑。

## 改动文件

- `app/components/App/Main.vue` 恢复一个带左箭头的上级链接，保留主题颜色、长标签截断与移动及粗指针的 44 px 点击高度。
- `app/components/App/Files.vue`、`app/components/App/File.vue`、`app/pages/mount/[...slug].vue` 恢复上级计算。系统文件夹返回直属上级，文件详情返回所在文件夹，挂载子目录返回直属上级或挂载根。直接位于系统根目录下的文件和文件夹可返回首页。系统首页、挂载根和其他顶层页面没有返回链接。
- `app/utils/folder-nav.ts`、`app/utils/folder-nav.test.ts` 删除整链 helper 和断言，保留单级返回、挂载根和路径编码覆盖。
- `i18n/locales/en.json`、`i18n/locales/zh-CN.json` 删除面包屑文案键，保留返回链接的可访问名称。
- `scripts/test-fintrack-layout.cjs` 增加首页和挂载根无返回链接的断言，核对项目页只有一个可见、指向首页且可访问名称为 `Back to Home` 的返回链接，并确认无面包屑。

## 验证与交付

- 本机可用空间约 0.7 GB。使用 Node 22 的 TypeScript 支持和临时模块解析钩子定向运行 `app/utils/folder-nav.test.ts`，6 项通过。`git diff --check`、布局脚本语法检查和中英文 JSON 检查通过。
- 本机没有运行 `pnpm install`、全量 `pnpm test` 或浏览器布局脚本，也没有生成截图。全量测试、浏览器验证及 1280 px／390 px 深层目录改前改后截图由 box1 协调员验证。约定截图位置为 `shots-breadcrumb/before/` 和 `shots-breadcrumb/after/`，当前交付没有截图。
- GitHub 交付分支为 `origin/task/remove-breadcrumb`。本次没有合并 main 或部署。
