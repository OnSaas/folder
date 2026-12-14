# Folder 标签栏标题 + 侧栏默认/持久化修复

日期：2026-12-14
分支：`fix/title-aside-default`（基于 `main` @ `62efd26`）

## 复核结论

简报中的线索方向正确，但需要补充两个实际根因：

1. **标题**：仓库里其实已有 `useSeoMeta`（`settings.vue`、`auth/signin.vue`），但缺少全局默认标题与统一的 `titleTemplate`。由于 `routeRules` 对 `/**` 使用 `ssr:false`，SPA shell 中没有 `<title>`；页面标题也没有 `· Folder` 后缀。
2. **侧栏**：
   - `useAside` 的 `useState("aside", () => false)` 没有持久化，桌面端刷新后默认关闭。
   - `App/Header.vue` 的折叠入口被一个裸 `<template>` 包裹。该 `<template>` 会进入 DOM 的 `template.content`，不会渲染，因此切换按钮实际不在页面上（宽高为 0），并不能只归因于无效的 `variant="text"`。
   - 顺带发现 `settings.vue` 与 `CopyField.vue` 使用 `useClipboard` 但未导入，设置页实际 500（`useClipboard is not defined`）；已补上 `@vueuse/core` 导入，否则无法验证「设置 · Folder」。

## 修改内容

- `nuxt.config.ts`：新增 `app.head.title = "Folder"`，SPA shell / curl HTML 中直接存在 `<title>Folder</title>`。
- `app/app.vue`：新增 `titleTemplate`：
  - 无页面标题或标题就是 `Folder` → `Folder`
  - 其他页面 → `<页面名> · Folder`（不会出现 `Folder · Folder`）
- `app/components/App/Main.vue`：从既有 `title` prop 同步 `useHead({ title })`，覆盖首页、最近、收藏、已发布、回收站、文件/文件夹、挂载等主要页面；无标题时回落 `Folder`。
- `app/utils/aside.ts`（新增）：抽出可单测的纯逻辑：
  - `parseAsidePreference`：`open` / `closed` 之外全部视为非法。
  - `defaultAsideOpen` / `resolveAsideOpen`：桌面默认展开、移动默认收起，非法持久化值回退视口默认值。
- `app/composables/useAside.ts`：
  - 使用 `localStorage` 键 `folder-aside` 持久化 `open` / `closed`。
  - 首次读取时按 `(min-width: 640px)` 决定默认值；读到非法值时删除该项并回退默认值（自愈）。
  - `toggle` / `close` 均写回持久化值；刷新后保持用户最后选择。
- `app/components/App/Header.vue`：
  - 去掉裸 `<template>`，让折叠入口真正渲染。
  - `variant="text"` → `variant="ghost"`，并补 `aria-label`（打开/收起侧栏）、`aria-expanded`、`aria-controls="app-aside"`、tooltip 文案随状态切换。
- `app/components/App/Aside.vue`：补充 `id="app-aside"` 供开关按钮关联。
- `i18n/locales/{en,zh-CN}.json`：新增 `header.closeSidebar`。
- `app/pages/settings.vue`、`app/components/CopyField.vue`：补 `useClipboard` 导入。
- `app/utils/aside.test.ts`（新增）、`package.json`：接入现有 `pnpm test`，覆盖解析、非法值、桌面/移动默认值、持久化优先级与自愈回退。
- `app/layouts/default.vue` 未改动：Escape / meta_b / 移动端点外关闭逻辑保持原样。

未修改存储 / WebDAV / 生产数据逻辑。

## 测试与实测

### 自动化

- `pnpm test`：**114 tests / 31 suites 全绿**（包含新增 5 个 aside 用例）。
- `pnpm build`：**成功**（Nitro `cloudflare-module`，`dist/` 约 2.3 MB）。
- 说明：仓库当前没有 `eslint.config.*`，`pnpm lint` 本身不可执行，与本次修改无关。

### 构建产物 curl

将构建产物用 `wrangler dev`（本地模拟 KV/R2）跑在 `127.0.0.1:3001`：

```text
$ curl -s http://127.0.0.1:3001/
200
<title>Folder</title>
```

### 真实 Chromium（CDP）验证

使用本机 Chromium 154 headless + CDP，桌面 1280x900、移动 390x844；本地登录后实测：

| 场景 | 结果 |
| --- | --- |
| 桌面首次加载 | `<title>Folder</title>`，侧栏可见（x=0），`localStorage["folder-aside"]=null` |
| 桌面折叠入口 | 可见，40px 宽，`aria-label="Close Sidebar"`，`aria-expanded=true` |
| 点击折叠 | 侧栏 `x=-240`，持久化 `closed` |
| 折叠后刷新 | 仍收起，持久化 `closed` |
| `Ctrl+B`（非 macOS 下 meta_b 映射） | 侧栏打开，持久化 `open` |
| `Escape` | 侧栏收起，持久化 `closed` |
| 设置页 | `<title>设置 · Folder</title>`，无 `Folder · Folder` |
| 移动首次加载 | 侧栏收起，持久化 `null` |
| 移动点按钮 | 抽屉打开，持久化 `open` |
| 移动点外部 | 抽屉关闭，持久化 `closed` |
| 移动端内导航（客户端路由） | 抽屉关闭 |
| 非法持久化值 `garbage` | 桌面回退展开、移动回退收起，键被清除 |

截图（工作树外，协调员可直接取用）：

- `/tmp/folder-title-aside/desktop-default.png`：桌面默认标题 + 侧栏可见 + Header 收起入口
- `/tmp/folder-title-aside/desktop-collapsed.png`：桌面折叠后，Header 展开入口可见
- `/tmp/folder-title-aside/desktop-collapsed-reload.png`：折叠后刷新仍收起
- `/tmp/folder-title-aside/desktop-escape-closed.png`：Escape 收起
- `/tmp/folder-title-aside/settings-title.png`：英文设置页 `Settings · Folder`
- `/tmp/folder-title-aside/settings-zh-title.png`：中文设置页 `设置 · Folder`
- `/tmp/folder-title-aside/mobile-default.png`：移动默认收起
- `/tmp/folder-title-aside/mobile-open.png`：移动抽屉打开
- `/tmp/folder-title-aside/mobile-outside-closed.png`：点外部关闭
- `/tmp/folder-title-aside/mobile-invalid-stored.png`：移动非法持久化值自愈
- `/tmp/folder-title-aside/desktop-invalid-stored.png`：桌面非法持久化值自愈至展开

## 备注

- 本分支未合并 `main`、未部署。
- 本地测试使用临时 wrangler 配置与 `/tmp` 下的 KV/R2 模拟数据，未触碰生产数据。
- 完工清理了 `node_modules`、`.nuxt`、`dist` 等构建产物；复核时重新 `pnpm install --frozen-lockfile` 即可。

DONE
