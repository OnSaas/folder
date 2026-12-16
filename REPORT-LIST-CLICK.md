# 文件列表点击与菜单对齐

- 分支 `task/list-click-select`
- 实现提交 `635597d`，报告另做提交。
- 验证基线 `acaf032`。两次跟进 `origin/main`，最终纳入了上游的移动端菜单定位与回收站保留规则更新。

## 实现

- `app/components/File.vue` 和 `app/components/MountFile.vue` 共用 `app/utils/file-click.ts` 的点击规则。图标按钮切换选中，并用 `aria-pressed` 暴露状态。普通模式下点击名称或空白会进入文件夹或打开现有的文件预览。多选模式下名称和空白也切换选中。System 回收站继续使用选中行为。
- 两类存储的网格和列表都由各自的同一个组件渲染，共用上述行为。网格缩略图区切换选中，标题与卡片空白沿用打开或多选行为。选中的行使用背景高亮，选中的网格卡片使用原有的边框和描边。
- `app/components/FileMoreMenu.vue` 为两类存储提供同一个三点菜单按钮和移动端菜单定位。列表行占满容器，名称列吸收剩余宽度并截断长文本，菜单按钮固定在最后一列。网格菜单位于卡片底部标题栏右侧。按钮阻止点击冒泡，菜单保留「选中」操作。
- `app/components/App/Files.vue` 和 `app/pages/mount/[...slug].vue` 同步表头列宽。System 列表把实际鼠标事件交给已有的 Shift 范围选择逻辑。名称与图标保留原生键盘按钮行为，System 的行级控件隔离 Enter 与全局快捷键。保留规则徽标随图标一起点击，并保留提示和无障碍标签。
- `app/utils/file-click.test.ts` 增加点击规则和两个组件的结构回归断言，沿用现有测试入口。

## 验证

| 检查 | 结果 |
| --- | --- |
| `npm test`，最新基线 | 316 通过，0 失败 |
| `npm test`，功能分支 | 322 通过，0 失败 |
| `npm run build` | 通过 |
| `npm run lint` | 仓库缺少 ESLint 配置。以相同的临时 Nuxt 配置扫描，基线和分支均为 307 个错误、74 条警告。使用基线生成的 ESLint suppressions 复跑，分支 0 个新增错误。 |

Playwright Chromium 在 Wrangler 本地预览中验证图标选择、名称键盘打开、点击空白进入、文件预览、菜单独立打开及菜单内选中、多选、保留规则徽标、网格和列表。列表菜单按钮与行右边缘的距离，390 px 移动端为 8 px，1280 px 桌面端为 12 px。网格菜单与卡片右边缘相距 11 px（含 1 px 边框）。

截图目录为 `/data/workspace/folder-list-click-shots/`。

| 文件 | 数据来源 |
| --- | --- |
| `mobile-system-list-390.png` | 390 px System 列表。Wrangler 模拟的本地 KV/R2，通过应用 API 创建文件、目录和保留规则。Archive 行已选中。 |
| `desktop-system-list.png` | 1280 px System 表格。同一批本地数据。 |
| `mobile-mounted-list-390.png` | 390 px 挂载列表。真实挂载页面使用 Playwright 拦截的挂载配置、目录列表和文件预览响应。Archive 行已选中。 |

验证使用本地存储和浏览器模拟响应。挂载交互覆盖到浏览器的文件预览请求，真实挂载驱动不在本次截图验证范围内。构建日志包含既有的重复导入与 Nitro 调度任务警告。截图与 brief 保存在本地。
