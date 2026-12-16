# 列表、回收站、顶栏

基线是当时的 `origin/main` `ef283aa`（保留规则与 WebDAV 口令已经在上面）。功能合进 `main` 的合并提交是 `a4dfb1b4637045dd2751a99179a57b5909580a3b`（PR #11）。分支提交 `49446a29fc66d2ee45998ade544315f794e9fbf9`。

## 列表

桌面列表在名称旁边排四列：名称、大小、修改时间、类型。列宽是固定的（名称 16rem，大小 6rem，修改时间 9rem，类型 6rem），不再把名称拉成弹性列，所以大小和时间贴在名称右侧，而不是贴到屏幕最右边。

文件夹大小：能算出的总字节数大于 0 时显示容量；算不完或总大小为 0 时显示项数，例如「1 项」。主存储列表会带上直接子项数。移动端（390）不排这三列，名称下面留一行大小或项数，名称不被挤扁。390 宽没有横向溢出。

## 回收站

回收站工具栏有「清空回收站」。选中一项后，底栏有「永久删除」。两个操作都先弹出确认，文案写明会从存储中删除且无法恢复。

确认后走 `POST /api/files/purge`。单条是 `{ ids }`，清空是 `{ all: true }`。后端删掉对应的 R2 对象（有 `trashKey` 就删回收站对象；没有则只在该路径已经没有活文件时删原路径）和 KV 记录。文件夹按路径前缀带上回收站里的后代，避免 `a` 误伤 `a-b`。删完列表会刷新。本地浏览器里先永久删除一条，剩下一条，再清空，列表变成「没有文件」。

## 顶栏

顶栏是一行：左侧 logo 和侧栏按钮，中间搜索，右侧主题和账号。侧栏打开时图标是 `panel-left-close`，收起时是 `panel-left`，不再用 X。桌面搜索在顶栏中线，宽度 576px（`max-w-xl`）。390 下 logo 隐藏，搜索仍在一行中间，没有撑出屏幕。

## 跨存储

文件夹菜单里的「复制到其他存储」「移动到其他存储」不再因为是文件夹而禁用。目标列表只留启用且可写、又不是源本身的存储。本地建了一个 OpenList 存储后，对话框里能选中 `OpenList · openlist`。

文件夹复制会收集目录里的文件再逐个传输（最多 100 个文件，单文件仍是 20MB 上限）。移动要等复制成功才删源：主存储进回收站，远端存储删远端对象。单文件移动仍保留原来的行为，复制成功后源文件留着，并返回需人工处理的提示。

单元测试用内存驱动覆盖了主存储文件夹拷到 OpenList、以及 OpenList 文件拷回主存储。没有对线上 OpenList 或生产 R2 做真实传输。

## 测试

`pnpm test`：248 通过，0 失败。这是 rebase 到 `ef283aa` 之后的总数，里面包含这次新增的列宽、文件夹体积、永久删除和跨存储用例，也包含 main 上已有的保留规则和 WebDAV 口令用例。

GitHub Actions 的 Test 步骤同样是 248 通过，0 失败。

本地浏览器是 Chromium，中文，1280 与 390。开发服务器是工作树里的 `nuxt dev`（127.0.0.1:4793），数据在本机 hub，没有连生产 KV 或 R2。核对过：列表四列和「1 项」、顶栏 panel-left 与居中搜索、文件夹菜单两项可点、对话框能选中 OpenList、永久删除确认、清空确认、清空后的空列表，以及 390 无横向溢出。

## 部署

Actions [49815534458](https://github.com/OnSaas/folder/actions/runs/49815534458) 成功，约 1 分 26 秒。线上构建 `buildId` `c7a888a5-573f-4cfd-9e2d-74508170a022`。

对 https://box.oonn.me 的只读检查（浏览器 UA，没有写生产 KV）。`POST /api/files/purge` 在未登录时是 401，请求体没有进入删除逻辑。

| 请求 | 结果 |
|---|---|
| `GET /` | 200，`buildId` 已换成 `c7a888a5-573f-4cfd-9e2d-74508170a022` |
| `GET /trash` | 200 |
| `GET /favicon.svg` | 200，仍是 `#C43D10` / `#FF7847` |
| `GET /api/files/trash` | 401 |
| `POST /api/files/purge` | 401 |
| 新的前端包 | 含「清空回收站」、`panel-left-close`、`chooseTarget`、`deleteForever` |

## 截图

本地开发服务器，测试数据，不是生产账号。

- `screenshots-list-trash/list-desktop-1280.png`
- `screenshots-list-trash/list-mobile-390.png`
- `screenshots-list-trash/menu-cross-1280.png`
- `screenshots-list-trash/menu-mobile-390.png`
- `screenshots-list-trash/dialog-open-1280.png`
- `screenshots-list-trash/dialog-cross-1280.png`
- `screenshots-list-trash/trash-desktop-1280.png`
- `screenshots-list-trash/trash-selected-1280.png`
- `screenshots-list-trash/trash-confirm-1280.png`
- `screenshots-list-trash/trash-empty-confirm-1280.png`
- `screenshots-list-trash/trash-emptied-1280.png`
- `screenshots-list-trash/trash-mobile-390.png`

## 回滚

```
git revert a4dfb1b4637045dd2751a99179a57b5909580a3b
```

推到 `main` 会再部署一次。
