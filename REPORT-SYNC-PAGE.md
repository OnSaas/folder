# 同步页合并

基线 `origin/main` `3383e65`。功能合进 `main` 的合并提交是 `d7a311882b8a02a94c4ccbded415a6cde5fdb093`（PR #9）。分支提交 `9c3cd240689a02f6abbc70db80e0cbf236c90f7c`。

## 页面

`/sync` 现在是唯一的同步页，标题「同步」。

- 上半是任务列表：新建、立即运行、编辑、启停、运行历史、删除都还在。新建任务仍套用「设置 → 备份」里的默认策略。`/sync?create=1` 仍会打开创建表单。
- 下半是原来的传输中心：传输 / 活动记录两个标签、刷新、暂停、取消、重试、进度和失败原因。接口仍是 `GET /api/transfers`、`GET /api/transfers/activity`、`POST /api/transfers/:id`。列表本身没有分页或筛选控件，接口仍返回最近运行，这部分没有改。

侧栏「同步」组只留一个「同步」入口。传输中心入口已删。

## 旧路由

- `GET /transfers` 和 `GET /transfers/` 返回 301，`Location: /sync`。
- `/api/transfers` 不在这条规则里。未登录时仍是 401。
- 旧书签 `/settings#sync`（任务列表还在设置里时的地址）在登录后的客户端会回到 `/sync`。`/settings#backup` 仍停在备份默认策略。

## Favicon

标签图标和页头 `Logo` 同一块图形：圆角橙色底 `#C43D10`，深色 `#FF7847`，上面是原来的白色文件夹描边。

- `/favicon.svg` 用 `prefers-color-scheme` 切换底色
- `favicon-16.png` / `favicon-32.png` 与对应的 dark PNG
- `favicon.ico` 含 16 和 32，浅色底。原来没有 apple-touch-icon，这次没有新加。

## 测试

`pnpm test`：214 通过，0 失败。GitHub Actions 的 Test 步骤同样是 214 通过，0 失败。

本地浏览器（Chromium，中文，1280 与 390）核对过：标题「同步」、两个小节、侧栏只有一个同步入口、新建弹窗仍有名称 / 源路径 / 目标 / 模式、活动记录能切到「暂无活动」、`/transfers` 落到 `/sync`、`/settings#sync` 落到 `/sync`、`/settings#backup` 留在设置。390 宽没有横向溢出。

## 部署

Actions [49808497806](https://github.com/OnSaas/folder/actions/runs/49808497806) 成功，约 1 分 18 秒。线上构建 `buildId` `caf8e965-8c88-4095-ba42-fb55405efd73`。

对 https://box.oonn.me 的只读检查（浏览器 UA，没有写生产 KV）：

| 请求 | 结果 |
|---|---|
| `GET /` | 200 |
| `GET /sync` | 200，HTML 带新的 favicon 链接 |
| `GET /settings` | 200 |
| `GET /transfers` | 301 → `/sync` |
| `GET /transfers/` | 301 → `/sync` |
| `GET /api/transfers` | 401 |
| `GET /favicon.svg` | 200，`#C43D10` / `#FF7847` |
| `GET /favicon.ico` | 200，859 字节，与仓库文件一致 |
| `OPTIONS /dav` | 200，`dav: 1` |

## 截图

本地开发服务器，空数据，不是生产账号。

- `screenshots-sync-page/sync-desktop-1280.png`
- `screenshots-sync-page/sync-mobile-390.png`
- `screenshots-sync-page/sidebar-desktop.png`
- `screenshots-sync-page/sidebar-mobile-390.png`
- `screenshots-sync-page/sync-activity-1280.png`
- `screenshots-sync-page/favicon-tab.png`
- `screenshots-sync-page/tab-window.png`

## 没动

同步引擎、D1、队列和生产 KV 都没改。本地验证用的是工作树里的临时 `.env`，没有连生产存储。

## 回滚

```
git revert d7a311882b8a02a94c4ccbded415a6cde5fdb093
```

推到 `main` 会再部署一次。
