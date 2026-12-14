# Folder 文件卡片等宽等高 + 去掉路径面包屑

分支 `feat/system-rename-blob-fix`。只改本地代码，没有合 main，没有部署，没有动生产数据。本地测试文件写在本机 `.data/hub`。

## 卡片

网格卡片原先用 `line-clamp-2` + `break-all`，长名折行就把信息区撑高，同行短名卡片更矮。锁标、分享标和删除时间也挤在可变高度的信息区里。

现在每张卡片的结构高度固定：

- 网格：图标区 `aspect-square` 且 `overflow-hidden`，信息区固定 `h-16`。名称一行截断，`title` 悬浮看全名。摘要和删除时间挤在同一条固定高度的元信息行里。
- 列表：整行固定 `h-24`，图标 `size-24`，信息区同样 `h-24`。
- 有无锁标、公开地球标、长短名称都不改变外框。骨架屏用同一套高度，避免加载后跳动。

## 面包屑

设置页顶部的「设置 / 当前分组 + 复制」整行去掉。文件根目录、最近、收藏、已发布、回收站、挂载根目录都不显示路径行。

进入文件夹后只留一个返回上级：根下的文件夹回到首页，更深的文件夹回到直接父级，名称过长同样截断并带 `title`。挂载目录同样只在子路径显示返回上一级。

文件夹接口原先把展示路径交给 `getBreadcrumb`，而索引键是带桶名前缀的对象路径，面包屑一直是空的，返回上级会全部落到首页。列表和文件夹接口改为传 `objectPath`。

挂载页文件名 `[[...path]].vue` 被编成了带字面量 `]` 的路由 `/mount/:mountPath()/:path(.*)*]`，点侧栏 Archive 实际落到文件页的全匹配路由，页面是空的。改成 `/mount/:slug(.*)*`，第一段是挂载名，后面是子路径。

## 实测

本地 `pnpm dev`（127.0.0.1:4791）。同一行里短名 `a`、长名 `clash-verge-rev-backup`、带锁的私有文件夹和带地球标的 `readme.txt`：

| 视图 | 视口 | 卡片尺寸 | 信息区 | 图标区 |
| --- | --- | --- | --- | --- |
| 网格 | 1280 浅色 / 深色 | 196.25 × 260.25 | 64 | 196.25 |
| 网格 | 390 浅色 / 深色 | 163 × 227 | 64 | 163 |
| 列表 | 1280 浅色 / 深色 | 宽 1121 × 高 96 | 96 | 96 |
| 列表 | 390 浅色 / 深色 | 宽 358 × 高 96 | 96 | 96 |

同一视图里 7 张卡片高度只有一个值，横向没有溢出。

- 文件根目录和设置四个分组没有面包屑，也没有路径复制按钮。
- 进入 `clash-verge-rev-backup-child` 时返回链接是父文件夹 `clash-verge-rev-backup`，不是首页。390 宽同样有这条返回。
- 挂载根 `/mount/archive/` 没有返回条。子路径 `/mount/archive/photos` 的返回是 `Archive` → `/mount/archive/`。该挂载列出对象时返回了一句英文失败原因，页面本身没有面包屑。没有往这个挂载写入文件。

截图在 `screenshots-card-equal-height/`：`grid-light-1280.png`、`grid-dark-1280.png`、`grid-mobile-390.png`、`grid-mobile-dark-390.png`、`list-light-1280.png`、`list-dark-1280.png`、`list-mobile-390.png`、`list-mobile-dark-390.png`、`settings-general-light-1280.png`、`settings-general-dark-1280.png`、`settings-general-mobile-dark-390.png`、`settings-storage-light-1280.png`、`settings-storage-mobile-390.png`、`deep-light-1280.png`、`deeper-light-1280.png`、`deeper-mobile-390.png`、`mount-root-dark-1280.png`、`mount-nested-dark-1280.png`。

## 验证

- `pnpm test`：157 项通过，0 失败。新增 `parentFromBreadcrumb`、`parentFromMountPath`、`mountSegments`。
- `pnpm build`：通过。沿用仓库既有的重复自动导入和 `sync:tick` 警告，没有新增报错。

DONE
