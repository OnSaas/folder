# Folder 默认存储改名 System + Blob not found 修复

分支 `feat/system-rename-blob-fix`，基线 `main@89b311f`。本次只改本地代码与单测，没有合 main、没有部署、没有动生产数据，也没有迁移任何存储记录。

## 根因

`Blob not found` 来自设置 → 存储页的「测试连接」：默认存储的连接测试会调用 `R2Driver.test()`，它用 `hubBlob().head("__folder_probe__")` 探测一个不存在的对象。NuxtHub 的 `blob.head()` 对缺失对象抛 `createError({ statusCode: 404, message: "Blob not found" })`，而不是按可空返回；`R2Driver.head()` 直接把该异常上抛，测试结果变成 `{ ok: false, message: "Blob not found" }`。前端 `StorageManager.testOne()` 再把标题 `settings.statusError`（「异常」）和原始内部串直接放进 toast，就成了截图里的「异常 Blob not found」。设置存储页加载本身只请求 `/api/storages` 与 `/api/bucket`（都不读 blob key），页面上的 blob 请求只有这条连接测试，因此之前失败的「用量统计/配额」路径可以排除。

修复：

- `R2Driver.head()` 把缺失对象（404 / `Blob not found`）按 `null` 返回，符合 `StorageDriver.head` 的可空约定；`test()` 探测到 `null` 视为连通。真实异常照旧上抛。
- 各驱动 `test()` 的真实错误统一收敛成 `credentials` / `bucket` / `permission` / `cors` / `unreachable` 提示码，新增 `driverErrorHint()`；前端按语言映射成人话，未知异常也回落到「无法连接该存储」，不再把内部错误串直接展示给用户。
- 默认存储展示名 `Primary` → `System`，只改展示层：内部 `id` 仍为 `primary`、`mountPath` 仍为 `primary`，已有同步任务、传输记录和 D1/KV 数据引用不受影响。
- 活动记录若历史里持久化过旧展示名 `Primary`，读取时映射为当前默认存储名 `System`，同样不改存量数据。

## 默认存储来源

默认存储就是部署绑定的 R2 主存储：`nuxt.config.ts` 开启 `hub.blob`，Wrangler 把 R2 桶绑定为 `BLOB`，`PRIMARY_STORAGE`（`id: "primary"`）由 `R2Driver` 通过 `hubBlob()` 直接读写该绑定，所以它随部署存在，不是用户新建的存储。

## 改动文件

- `server/repositories/storage.ts`、`server/api/storages/[id].put.ts`：默认存储展示名改为 `System`，`id`/`mountPath` 保持 `primary`；仅剩的“内置存储不可删除”提示同步改称 System
- `server/storage/drivers/r2.ts`：缺失 blob 按空处理；连接测试返回提示码
- `server/storage/drivers/errors.ts`（新增）：驱动错误提示码归一化
- `server/storage/drivers/s3.ts`、`webdav.ts`、`onedrive.ts`、`gdrive.ts`：连接测试真实错误改用提示码
- `app/components/StorageManager.vue`：连接测试文案走 i18n 人话映射，异常兜底不再露出原始错误串
- `i18n/locales/en.json`、`i18n/locales/zh-CN.json`：新增连接失败提示文案（末句不加句号）
- `server/utils/storages.ts`：新增 `displayStorageName()`，只在展示层映射旧名 `Primary`
- `server/api/transfers/activity.get.ts`：活动记录展示名同步为 `System`
- `server/storage/drivers/contract.test.ts`、`server/storage/drivers/s3.test.ts`：新增回归测试
- `screenshots-system-rename/`：本地实测截图（存储页、连接测试、390 px）

## 验证

- `pnpm test`：152 项通过，0 失败。新增覆盖：缺失 blob 的 `head()` 返回 `null` 且连接测试成功；`PRIMARY_STORAGE.name` 为 `System` 且内部 `id`/`mountPath` 仍为 `primary`；旧 `Primary` 仅展示层映射；驱动错误只返回提示码。
- `pnpm build`：通过（沿用仓库既有的重复自动导入、`sync:tick` 等警告，无新增报错）。
- 本地 `pnpm dev`（127.0.0.1:4791，仅本地测试口令，写入本机 `.data/hub`）：浏览器实测存储页显示 `System · R2`，页面加载无报错 toast；点「Test connection」后 toast 为 `Connected`，不再出现 `Blob not found`；390 px 下无横向溢出。截图见 [`screenshots-system-rename/storage-light.png`](screenshots-system-rename/storage-light.png)、[`storage-tested-light.png`](screenshots-system-rename/storage-tested-light.png)、[`storage-mobile-390.png`](screenshots-system-rename/storage-mobile-390.png)。

DONE
