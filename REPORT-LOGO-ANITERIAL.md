# Folder logo 换 aniterial folder 图标

Roye 2026-12-31 选定 mizorewww/aniterial 的 folder 图标，并定规格：图标在容器里铺满、不用主题色填充边缘、保持圆角。

## 落点盘点（改前）

- 侧栏品牌行（含桌面折叠窄栏、移动抽屉）：`app/components/Logo.vue`，橙色主题底方块（`bg-(--folder-primary)`，36×36）内嵌 20×20 旧描边字形 `app/assets/icons/logo.svg`，唯一消费者 `app/components/App/Aside.vue`；顶栏无 Logo（上一线已删）。
- 登录页：`app/components/auth/Card.vue` 用 `/logo.png` / `/logo-dark.png` 字标图（蓝底方块 + Folder）。
- 标签页：`public/favicon.svg`（橙底圆角方块 + 旧字形，深浅两色）、`favicon-16/32.png` 与 `-dark` 两张、`favicon.ico`，`nuxt.config.ts` head 引用。
- 无 apple-touch-icon、无 manifest/PWA 图标。
- `public/logo-mark.png` 无任何引用。

## 改动

- `Logo.vue` 改为内联 aniterial folder SVG（`#F57C00` / `#FFC107` + 白纸），容器按图标比例（23.2/19.4）高 36（登录 lg 高 48），图标铺满容器四边、无主题色填边，容器 `overflow-hidden` + 圆角（rounded-lg/xl）裁切；入场动画、hover 重播、`prefers-reduced-motion` 关闭动画。侧栏、折叠窄栏、移动抽屉、登录页共用同一组件。
- 登录页去掉字标 PNG，改为大号 Logo + Folder 文字。
- favicon 全套换新：`favicon.svg`（同动画与 reduced-motion，圆角 clip、透明角）、`favicon-16/32.png`、`favicon.ico`（16/32/48）；新增 `apple-touch-icon.png`（180）、`icon-192/512.png` 与 `manifest.webmanifest`，head 同步引用。PNG 由图标 SVG 渲染，字形铺满画布宽度、上下透明、圆角透明角（半径 22%），深浅色共用一套。
- 删除旧资产：`app/assets/icons/logo.svg`、`public/logo.png`、`logo-dark.png`、`logo-mark.png`、`favicon-16-dark.png`、`favicon-32-dark.png`，全仓 grep 无残留引用。
- 出处：MIT，Copyright (c) 2026 mizorewww，Material 轮廓 Apache 2.0；`Logo.vue` 与 `favicon.svg` 带出处注释，全文存仓库根 `LICENSE-aniterial.txt`。
- 新增 `app/utils/logo.test.ts`（4 项）并加入 `npm test`。

## 验证

- 本地全量测试 673 过 / 6 失败，6 项为既有本地 DNS 环境问题（SSRF 守卫把公网域名解析到保留段），与基线 669 过 / 6 失败一致（+4 新测）。lint 既有损坏（缺 eslint.config），未动。
- `nuxt build` 成功，`dist/public` 只含新图标全套。
- 改前/改后截图（桌面 1280、移动 390、登录、折叠态、品牌特写、favicon 16/32 实际尺寸与放大、apple/PWA 192/512）在协调员工作区 `folder-logo-20261231/`。
