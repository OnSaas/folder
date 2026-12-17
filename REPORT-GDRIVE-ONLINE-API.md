# Google Drive 使用 OpenList 在线 API

## 上游契约

核对 OpenListTeam/OpenList 提交 `b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12`。上游 Google Drive 的 `Addition` 默认开启 `UseOnlineAPI`，默认地址为 `https://api.oplist.org/googleui/renewapi`。驱动初始化时调用刷新。官方授权页位于 `api.oplist.org`，回调为 `https://api.oplist.org/googleui/callback`。[meta.go L8–19](https://github.com/OpenListTeam/OpenList/blob/b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12/drivers/google_drive/meta.go#L8-L19) · [driver.go L33–38](https://github.com/OpenListTeam/OpenList/blob/b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12/drivers/google_drive/driver.go#L33-L38) · [官方授权说明](https://doc.oplist.org/guide/drivers/google_drive#_2-preparation)

- 在线刷新发送 GET，查询参数为 `refresh_ui=<刷新令牌>&server_use=true&driver_txt=googleui_go`，无请求体、专用请求头或客户端凭据。[util.go L51–67](https://github.com/OpenListTeam/OpenList/blob/b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12/drivers/google_drive/util.go#L51-L67)
- 在线结果为 JSON。上游要求 `access_token` 和 `refresh_token` 均非空，缺令牌时读取错误字段 `text`，成功时保存返回的刷新令牌。该分支未读取 `expires_in`。Folder 在响应带有有效的正数有效期时按秒使用，否则按 3600 秒缓存，提前 30 秒刷新。[util.go L55–80](https://github.com/OpenListTeam/OpenList/blob/b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12/drivers/google_drive/util.go#L55-L80)
- Folder 保留自建模式原有的 `https://oauth2.googleapis.com/token` 表单 POST，发送 `client_id`、`client_secret`、`refresh_token` 和 `grant_type=refresh_token`。文件和配额请求仍直连 Google Drive API。上游的自建实现使用 Google 的另一个令牌地址，定义了 `error` 和 `error_description`。[util.go L180–224](https://github.com/OpenListTeam/OpenList/blob/b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12/drivers/google_drive/util.go#L180-L224) · [types.go L12–15](https://github.com/OpenListTeam/OpenList/blob/b3061d87af4a3d1c0cf35f93f1634cd5e5c55f12/drivers/google_drive/types.go#L12-L15)

## 实现决定

- Folder 默认使用自建模式，缺少模式配置的旧记录也按自建模式加载。切到在线可保留已有刷新令牌，密文仅存刷新令牌。切回自建须提交完整凭据。两种模式各自需要与所用 OAuth 客户端匹配的令牌。
- 在线更新要求响应包含刷新令牌，与 OneDrive 允许省略该字段的逻辑有区别。响应返回相同令牌时跳过回存。返回新值时更新实例，并重新读取解密记录核对旧令牌，再检查密文后最多写一次 storage 键。
- 同一实例共享进行中的刷新。Google API 返回 401 时，可重放的请求至多重试一次。刷新和文件请求使用固定错误文案，跳过上游原始错误内容，令牌请求禁止重定向。
- 管理员表单测试以 `Cache-Control: no-store` 返回本次轮换的令牌，即使随后探活失败，表单也会静默更新。保存使用表单当前值。已存储探活写状态前重读记录，保留探活及配额查询期间发生的轮换。

## 改动文件

| 文件 | 用途 |
| --- | --- |
| `server/storage/drivers/gdrive.ts` | 在线刷新、并发去重、401 重试、错误清洗和轮换 |
| `server/storage/drivers/factory.ts`、`server/storage/drivers/index.ts` | 构造驱动、连接模式和已存驱动轮换回调 |
| `server/repositories/storage.ts` | 复用带密文检查的单键更新 |
| `server/utils/storages.ts` | 公共配置、凭据校验与模式切换 |
| `server/api/storages/test.post.ts`、`server/api/storages/[id]/test.post.ts` | 返回表单轮换值及保留已存轮换 |
| `app/components/StorageManager.vue`、`i18n/locales/en.json`、`i18n/locales/zh-CN.json` | 共用桌面与移动表单以及中英文文案 |
| `server/storage/drivers/gdrive.test.ts`、`package.json` | 15 项离线回归及全量测试入口 |
| `shots-gdrive-online/` | 四张浏览器截图 |
| `REPORT-GDRIVE-ONLINE-API.md` | 契约核对及验证记录 |

## 验证

最终基线为 `origin/main` 的 `691d20d`，包含存储图标与配额显示更新。

- `pnpm test`，486/486 通过，89 个测试组，0 失败。
- `pnpm build` 通过。构建输出重复自动导入、定时任务注册及 Tailwind 转换相关警告。
- Chromium 在本地 Miniflare 的独立 KV 和 R2 中完成桌面与移动流程。验证了开关与 Client ID/Secret 显隐、匿名探活返回 401、表单响应禁止缓存、mock 令牌轮换回填、保存请求使用回填值、保存后的独立配额查询使用该值、已存探活成功，重开编辑后开关回显且凭据留空、操作菜单向下展开，以及类型选择对号靠右。

| 设备 | 关闭 | 开启 |
| --- | --- | --- |
| 桌面 1280 × 900 | [desktop-off.png](shots-gdrive-online/desktop-off.png) | [desktop-on.png](shots-gdrive-online/desktop-on.png) |
| 移动 390 × 844 | [mobile-off.png](shots-gdrive-online/mobile-off.png) | [mobile-on.png](shots-gdrive-online/mobile-on.png) |

## 已知限制

- 在线模式使用固定的 OpenList 官方刷新端点，服务可用性及令牌能否刷新取决于 OpenList 和 Google。本次验证使用 mock，未发出真实 Google 或 OpenList OAuth 请求。
- KV 不提供原子条件更新。回写前检查能跳过已观测到的并发覆盖，跨 isolate 的最终读写仍存在竞态窗口。KV 回存失败时，本实例继续使用内存中的新令牌。
