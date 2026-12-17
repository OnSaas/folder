# OneDrive 使用 OpenList 在线 API

## 上游契约

核对了 OpenListTeam/OpenList 提交 `b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12`。驱动入口在 `driver.go`；刷新实现自 `util.go` 的 `refreshToken` 进入 `_refreshToken`。[`driver.go`](https://github.com/OpenListTeam/OpenList/blob/b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12/drivers/onedrive/driver.go) · [`util.go`](https://github.com/OpenListTeam/OpenList/blob/b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12/drivers/onedrive/util.go#L64)

- 在线刷新向 `https://api.oplist.org/onedrive/renewapi` 发送 GET，查询参数为 `refresh_ui=<刷新令牌>&server_use=true&driver_txt=onedrive_pr`。请求无 body，驱动未设置专用认证或 Content-Type 请求头，也未发送 client ID、client secret 或 region。默认地址及 `global` 默认区域定义在 Addition 中。[`util.go`](https://github.com/OpenListTeam/OpenList/blob/b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12/drivers/onedrive/util.go#L75) · [`meta.go`](https://github.com/OpenListTeam/OpenList/blob/b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12/drivers/onedrive/meta.go)
- 在线结果是 JSON 对象，OpenList 读取 `access_token`、`refresh_token` 和错误字段 `text`。上游驱动没有读取 `expires_in`。Folder 在响应提供 `expires_in` 时按秒计算有效期，否则沿用 3600 秒默认值，并保留提前 30 秒更新的逻辑。Folder 接受缺少新刷新令牌的成功响应，此时保留当前令牌。[`util.go`](https://github.com/OpenListTeam/OpenList/blob/b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12/drivers/onedrive/util.go#L75)
- global 自建应用走 `login.microsoftonline.com` 的 OAuth 接口和 `graph.microsoft.com` 的 Graph 接口。在线模式使用固定的 OpenList 刷新地址，文件操作仍走 global Graph。OpenList 的 Microsoft 分支使用表单 POST，解析 `error` 和 `error_description`（`TokenErr`）。Folder 保留已有的 Microsoft POST 参数和 scope。[`util.go`](https://github.com/OpenListTeam/OpenList/blob/b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12/drivers/onedrive/util.go#L24) · [`types.go`](https://github.com/OpenListTeam/OpenList/blob/b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12/drivers/onedrive/types.go#L14)

## 实现决定

- 使用方案 (a)。原表单仅为 OpenList 存储提供保存前测试。OneDrive 现在也能用表单凭据发起测试，受管理员会话保护的接口以 `Cache-Control: no-store` 返回本次轮换的刷新令牌，表单静默替换该值。即使令牌刷新成功后 Graph 探活失败，也保留轮换结果。保存沿用表单最新令牌，避免再发一次刷新请求。
- 两种模式都复用同一驱动实例的并发刷新请求。收到 Graph 401 时，可重放请求最多重试一次。已存驱动轮换时重新读取并解密记录，比较旧令牌，再检查密文未变，最多写一次 storage 键。已存储的重新测试在写入状态前重新读取记录，以保留探活或配额查询期间发生的轮换。
- 自建模式是默认值，兼容缺少该配置字段的记录。从自建切到在线可沿用已存刷新令牌，保存后只保留该字段。从在线切到自建须提交完整凭据。两种模式使用与各自客户端匹配的刷新令牌。

## 改动文件

| 文件 | 用途 |
| --- | --- |
| `server/storage/drivers/onedrive.ts` | 在线刷新、缓存、并发去重、401 重试、错误清洗和轮换 |
| `server/storage/drivers/factory.ts`、`server/storage/drivers/index.ts` | 模式与轮换回调、已存驱动缓存 |
| `server/repositories/storage.ts` | 带密文检查的单键密钥更新 |
| `server/utils/storages.ts` | 公共配置、凭据校验与模式切换 |
| `server/api/storages/test.post.ts`、`server/api/storages/[id]/test.post.ts` | 表单探活的轮换结果、保留已存储的轮换 |
| `app/components/StorageManager.vue`、`i18n/locales/en.json`、`i18n/locales/zh-CN.json` | 桌面及移动表单、校验与中英文文案 |
| `server/storage/drivers/onedrive.test.ts`、`package.json` | 离线回归用例与测试入口 |
| `shots-onedrive-online/` | 四张截图 |
| `REPORT-ONEDRIVE-ONLINE-API.md` | 契约核对及验证记录 |

## 验证

- `pnpm test`，462/462 通过。
- `pnpm build`，通过。构建仍输出重复自动导入和定时任务注册警告。
- `pnpm lint`，基线缺少 ESLint 配置，命令退出码 2。使用同一份临时 Nuxt ESLint 配置进行对照，基线与分支均为 287 个错误和 87 条警告。
- Chromium 在本地 Miniflare 环境中验证开关、字段显隐、保存前测试使用 mock 轮换令牌、保存提交新令牌，以及重新打开编辑时的开关回显和密钥留空。所有令牌均为 mock，KV 与存储均为本地实例。

| 设备 | 关闭 | 开启 |
| --- | --- | --- |
| 桌面 | [desktop-off.png](shots-onedrive-online/desktop-off.png) | [desktop-on.png](shots-onedrive-online/desktop-on.png) |
| 移动 | [mobile-off.png](shots-onedrive-online/mobile-off.png) | [mobile-on.png](shots-onedrive-online/mobile-on.png) |

## 已知限制

- 在线模式仅覆盖个人版 OneDrive 全球区。官方在线服务必须可用。本次使用源码核对和离线 mock 验证，没有用真实账户探活。
- KV 的读写没有原子条件更新能力。回写之前重读和比较可跳过已观测到的并发更新，跨 isolate 的最终读写仍存在竞态窗口。KV 回存失败时，本驱动实例可继续使用内存中的新令牌直至实例退出。
