# 点击进入修复

- 分支 `task/click-fix-enter`
- 点击 bug 来自 `878a9015f0fede5b32ddf25415292fc59b7e4f63`。推送前 `origin/main` 已前进到 `053e48918801fc31c39a152f1201d342103a2ce8`（列表/网格两档视图，类型列改成图标，时间改成相对时间）。该提交上的缩略图按钮仍是 `h-16 w-full`，`@click` 仍传入 `'icon'`，bug 还在。分支已 rebase 到 `053e489`。没有合入 `main`，没有部署。
- 实现提交 `854f00b8094261de3a4cf338fae344bbb4a40e22`。本报告是其后的提交。
- 推送时 `origin/main` 又到了 `b0547703168c4d1f70e8a1b68311791f05f60475`（侧边栏页面和侧边栏测试）。这两笔提交没有改 `File.vue`、`MountFile.vue` 或 `file-click`。本分支仍基于 `053e489`，没有再 rebase。
- 未写生产 KV，未使用生产数据。

## 根因

`File.vue` 的 `onCardClick(event, target = "surface")` 和 `MountFile.vue` 的 `onCardClick(target = "surface")` 把网格缩略图整块绑成选中目标。

网格上的选中控件是：

```html
<button data-file-select class="... h-16 w-full" @click.stop="onCardClick($event, 'icon')">
```

挂载卡片对应 `onCardClick('icon')`，class 同样是 `h-16 w-full`。

`fileClickAction` 在 `options.target === "icon"` 时返回 `"select"`。缩略图井（卡片空白、灰色底）整块都是这个按钮，指针落在井上就带上 `target === "icon"`，走进选中分支，不进入文件夹、不开预览。名字按钮调用的是默认 `target = "surface"`，指针真正落在 `[data-file-name]` 上时本来就会打开。用户说的「点名字和空白也是选中」，实测对应的是落在整块缩略图按钮上的点击，以及网格纵向中点落在该按钮上的点击。列表行的大小、日期列本来就冒泡到卡片，走 surface，会进入。

共享判断函数没有把 surface 写反。错的是命中区域：整块井被当成图标。

## 修改

只动点击命中和分区，没有改导航、多选状态或菜单组件。

- `app/utils/file-click.ts`：新增 `fileClickZone` 与 `resolveFileClick`。从 `event.target` 向上找 `[data-file-menu]` → `ignore`，`[data-file-select]` → `icon`，其余 → `surface`。`fileClickAction` 仍是 Shift、图标、多选或已删除走 `select`，否则 `open`。文本节点会先走到父元素再 `closest`。
- `app/components/File.vue`、`app/components/MountFile.vue`：`onCardClick` 只接收鼠标事件，用 `resolveFileClick(event.target, …)` 决定 `open` / `select` / `ignore`。缩略图井改成非按钮容器（网格 `h-16 w-full`，列表 `size-8`）。选中按钮只盖住字形（网格居中 `size-8`，列表 `inset-0`）。保留规则徽标仍是带 `data-file-select` 的兄弟节点，点击选中。卡片、名字、字形都调用 `onCardClick`，不再写死 `'icon'`。
- Shift 点名字或空白仍发出 `select`，System 原有 `selectRange` 继续收到事件。挂载页本来没有 Shift 范围选择，没有新增。回收站 `deletedAt` 仍全部走选中。三点菜单仍由 `FileMoreMenu.vue` 的 `@click.stop` 挡住，分区结果为 `ignore`。

## 测试与构建

| 检查 | 结果 |
| --- | --- |
| `npm test`，brief 基线 `878a901` | 322 通过 |
| `npm test`，rebase 到 `053e489` 之后 | 343 通过，0 失败。本修复在 `file-click.test.ts` 新增 8 条（`fileClickAction` 的 Shift 1 条，`resolveFileClick` 按命中元素 7 条）。其余增加来自 `053e489` 已有的 view-mode 与 relative-time 测试。 |
| `npm run build` | 通过（rebase 之后重跑）。Nuxt 3.21.11 / Nitro cloudflare-module。日志里的重复导入、`sync:tick` 未定义、NO_COLOR、BrowserType 循环依赖、chunk 体积警告是原有的。 |

行为测试用 `closest` 桩模拟名字文本、缩略图井、字形、徽标、行空白和菜单，断言 open / select / ignore。模板断言要求两个组件都调用 `resolveFileClick(event.target`，且 `data-file-select` 按钮不再带 `h-16 w-full`。

## 浏览器实测

本地 `nuxt dev`（`127.0.0.1:4811`）。Playwright Chromium（`/usr/bin/chromium`，headless）用 `page.mouse.click` 点元素几何中心算出的坐标。列表数据由 `page.route` 拦截 `/api/**` 返回，登录走本地服务，会话 cookie 改成 SameSite=Lax、非 Secure，以便 HTTP 带上。没有写生产 KV。没有用键盘 Enter 代替名字点击，也没有 `dispatchEvent` 跳过冒泡。下面这张表是 rebase 到 `053e489` 之后对当前树重跑的结果。

| # | 要求 | 结果 |
| --- | --- | --- |
| 1 | 点文件夹名字进入，且不选中 | 通过。System 列表/网格、挂载列表/网格，1280 与 390：URL 变为 `/folder-1` 或 `/mount/demo/mount-folder`，`aria-pressed` 不是 true。 |
| 2 | 点行/卡片空白进入或开预览 | 通过。1280 列表空白落在大小列，网格空白落在缩略图井顶部（字形上方）。文件夹进入，文件打开预览且停在原 URL。390 列表的大小/日期列是 `hidden sm:block`，空白探针（菜单左侧 48px）落在名字按钮上，分区记成 `name`，点击仍然进入文件夹或打开预览。390 网格空白落在井上，分区是 `blank`，行为相同。 |
| 3 | 点文件名字开预览 | 通过。System 打开含 `click-note.txt` 的预览对话框，不选中。挂载文件名打开 popup，不选中，URL 留在 `/mount/demo`。 |
| 4 | 点图标切换高亮，不进入；再点取消 | 通过。四种组合、两个宽度：第一次 `aria-pressed=true` 且行/卡片高亮，URL 不变；第二次 `aria-pressed=false`，高亮消失。 |
| 5 | 三点只开菜单 | 通过。`[role=menu]` 为 1，未选中，未进入。 |
| 6 | 多选时点名字/空白只切换选中 | 通过。System 名字把文件夹和文件都选上，空白再选上第三项，URL 仍是 `/`。挂载同样选上两项；再点已选项空白取消该项，URL 仍是 `/mount/demo/`。 |
| 7 | Shift 范围选择（System） | 通过。1280 列表、1280 网格、390 列表：先点第一个图标，再 Shift 点最后一项名字，三项都选中，URL 仍是 `/`。390 网格没有单独跑 Shift；同一 `shiftKey` 分支已由上述三组和单测覆盖。挂载页仍无 Shift 范围选择。 |
| 8 | 网格与列表，System 与挂载 | 通过。上面四组都跑了。 |
| 9 | 390 与 1280 | 通过。两组视口都跑了上表。 |
| 回收站 | 名字点击保持选中 | 通过。1280 点 `gone.txt` 名字，`aria-pressed=true`，URL 仍是 `/trash`。 |

脚本里 3 条记为 FAIL 的只有 390 列表「空白」的分区标签（`zone=name` 而断言要求 `zone=blank`）。这三次点击都完成了进入或打开预览。原因是窄列表没有独立空白列，探针落在名字上。产品行为符合「点名字进入」。

## 截图

目录 `/data/workspace/folder-click-fix-shots/`。三张都是图标点击后的选中态，能看到高亮和右侧三点。本地 dev 计时条出现在画面底部。

| 文件 | 内容 |
| --- | --- |
| `desktop-list-selected-1280.png` | 1280 System 列表。`click-folder` 行粉色高亮，图标上有保留规则徽标，类型列是图标，三点在行尾。底部「1 selected」。 |
| `desktop-grid-selected-1280.png` | 1280 System 网格。`click-folder` 卡片橙色描边，徽标在缩略图右下，三点在标题栏右侧。 |
| `mobile-list-selected-390.png` | 390 System 列表。同一行高亮、徽标和右侧三点，底部「1 selected」。 |
