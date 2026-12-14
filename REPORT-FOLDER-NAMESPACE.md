# Folder 去掉默认空间命名（命名空间重构报告）

按 2026-12-14 指令执行：单用户多存储下主存储（R2）不再对外暴露空间名，地址路径/面包屑/链接一律不带默认空间名；外部存储按「存储名 + 实际路径」展示。直接重构，无旧路径兼容层。

## 落点清单（改动处）

- 存储定义/种子：`server/utils/owner.ts` 内部默认 bucket 名保留（它是 R2 key 与 KV 索引前缀的一部分，属于实现细节，不对外展示）。
- 解析层（新增）：`server/utils/namespace.ts` —— `toObjectPath(bucket, displayPath)` / `toDisplayPath(bucket, objectPath)`，在解析层把新路径形态映射回内部 `files/...` key，**未改动任何 R2 对象 key 与 KV 元数据**。
- 权限解析：`server/utils/permission.ts` `verifyBucket` 不再要求路由携带 bucket 段，统一解析到当前用户的默认 bucket 并校验归属。
- API 路由：`server/api/files/[bucket]/*` → `server/api/files/*`、`api/files/list/[bucket]/[id]` → `api/files/list/[id]`、`api/folder/[bucket]/[id]` → `api/folder/[id]`。
- 路由：`routes/preview|public/[bucket]/[...path]` → `[...path]`；`routes/upload/[bucket]/[id]/[action]/[...pathname]` → `routes/upload/[id]/[action]/[...pathname]`（上传路径在服务端拼回内部 key）。
- API 响应：`toApiFile` 的 `path`/`preview`/`search`/`folders 树` 统一返回展示路径（剥前缀），新增 `objectPath` 字段供服务端内部读写 blob/event 时使用（download、upload、move/copy/rename 事件均改用 `objectPath`）。
- WebDAV：`/dav`、`/webdav` 路径本身无空间名（不变）；PROPFIND 根 displayName 不再显示空间名；href 仍由内部路径剥前缀得到。
- sync 任务：`sourcePrefix` 改为相对根的新形态，`listSourceFiles`/`runSyncJob` 在解析层拼接默认 bucket 前缀；runs 接口的错误路径按展示形态返回。
- 前端：页面从 `/[bucket]/...` 迁移到根路径（`/`、`/[...id]`、`/file/[id]`、`/recent` 等），外部存储为 `/mount/[mountPath]/[[...path]]`；面包屑根节点为「首页」而不再显示空间名；全部 API 调用与生成链接去掉 bucket 段。
- 遗留清理：删除无调用方的 `server/utils/actions.ts` 与 `pathShouldStartWithBucketName`。

## 路径变化前后对照表

| 场景 | 旧形态（带默认空间名） | 新形态 |
|---|---|---|
| 主页/根目录 | `/files/` | `/` |
| 文件夹页 | `/files/<folderId>` | `/<folderId>` |
| 文件详情页 | `/files/file/<id>` | `/file/<id>` |
| 最近/收藏/已发布/回收站 | `/files/recent` 等 | `/recent` 等 |
| 设置页 | `/files/settings` | `/settings` |
| 外部存储目录 | `/files/mount/<mountPath>/<path>` | `/mount/<mountPath>/<path>` |
| 列表 API | `/api/files/list/files/root` | `/api/files/list/root` |
| 文件操作 API | `/api/files/files/delete` 等 | `/api/files/delete` 等 |
| 文件夹 API | `/api/folder/files/<id>` | `/api/folder/<id>` |
| 预览 | `/preview/files/docs/a.txt` | `/preview/docs/a.txt` |
| 公开分享 | `/public/files/docs/a.html` | `/public/docs/a.html` |
| 分片上传 | `/upload/files/<parentId>/<action>/<path>` | `/upload/<parentId>/<action>/<path>` |
| 下载 | `/api/files/files/download/<id>` | `/api/files/download/<id>` |
| WebDAV | `/dav/docs/a.txt`（本身无空间名） | 不变 |
| sync sourcePrefix | `files/docs` | `docs` |
| 面包屑 | `files / docs / a.txt` | `首页 / docs / a.txt` |
| R2 对象 key / KV path 索引 | `files/docs/a.txt` | **不变**（解析层映射） |

## 影响面（已接受旧链接失效）

- 所有旧 `/​<空间名>/...` 网页链接、`/preview/<空间名>/...`、`/public/<空间名>/...`、`/upload/<空间名>/...` 旧链接失效。
- 已存 sync 任务记录里 `sourcePrefix` 若带旧空间名前缀（如 `files/docs`），按新形态解析会整体失配（视作根的子路径 `files/docs`），需在同步设置里改填新形态；`failedPaths` 为内部路径，重试匹配不受影响。
- 收藏/回收站按文件 id 存储，不受路径形态影响；公开目录新链接不带空间名，旧公开链接失效。

## 验证

- `pnpm test`：109 tests / 109 pass / 0 fail（新增 `server/utils/namespace.test.ts` 3 个：路径映射往返、无 bucket 段时 verifyBucket 解析默认 bucket、越权 401；旧形态绑定测试已按新形态更新）。
- `pnpm build`：通过（exit 0）。

DONE
