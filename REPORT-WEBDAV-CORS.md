# REPORT: Folder WebDAV CORS for onme (auth.oonn.me)

## 根因

onme 导出页在浏览器里直接对 `https://box.oonn.me/dav/<filename>` 做 WebDAV 备份/恢复。跨源 PUT 带 `Authorization`、`Content-Type`、`If-None-Match`，属于需要预检的请求。

线上 `OPTIONS https://box.oonn.me/dav` 回了 200 和 `Allow`、`DAV: 1`，但没有任何 `Access-Control-Allow-*` 响应头，浏览器因此在预检阶段拦截，页面看到的就是 endpoint unreachable / blocked by CORS。

选型按 brief：Folder 侧加 CORS 白名单，只放 `https://auth.oonn.me`，不做 onme Worker 代理，不动 onme 仓库。

## 改动文件

| 文件 | 改动 |
| --- | --- |
| `server/utils/webdav.ts` | 新增 CORS 常量与 `davCorsOrigin` / `applyDavCors` / `davCorsPreflight` / `ifNoneMatchStar`；PUT 补 `If-None-Match: *` 前置条件 |
| `server/middleware/dav.ts` | 预检短路 + try/catch 包住 `handleDav`，成功与抛错两条路径都调用 `applyDavCors` |
| `server/utils/dav-cors.test.ts` | 新增 10 个 CORS 单测（新建文件，沿用 `dav-acceptance.test.ts` 的 harness 风格） |
| `package.json` | 把新测试文件加进 `test` 脚本 |

放在中间件层统一包装的理由：`handleDav` 有大量提前 return（PROPFIND/GET/HEAD/MKCOL/PUT/DELETE/COPY/MOVE/405）外加抛错路径，逐个改会漏；中间件一处包住 `handleDav` 的返回值和 catch 分支即可全覆盖，流式响应（`blob.body`）不需要读出内容就能加头。

`applyDavCors` 和 `davCorsPreflight` 内部都自查 `isDavPath`，不依赖调用方先判路径。这条最初只是中间件里的前置 guard，写测试时发现单独调用 helper 会给非 DAV 路径加头，于是把判据下沉进 helper，避免以后被误用。

## 头清单

预检（`OPTIONS` + `Origin` + `Access-Control-Request-Method`，且 Origin 在白名单）返回 **204**，不要求认证：

```
Access-Control-Allow-Origin: https://auth.oonn.me
Access-Control-Allow-Methods: OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, COPY, MOVE, PROPFIND
Access-Control-Allow-Headers: Authorization, Content-Type, Depth, If-None-Match, If-Match,
                              If-Modified-Since, If-Unmodified-Since, Destination, Overwrite,
                              Range, X-Requested-With
Access-Control-Max-Age: 86400
Vary: Origin, Access-Control-Request-Method, Access-Control-Request-Headers
```

`Access-Control-Allow-Methods` 直接复用现有 `DAV_ALLOW`，与 `Allow` 头同源，不会出现声明了却未实现的方法。

实际请求（Origin 在白名单），成功响应和 401/403/404/412/5xx 错误响应都带：

```
Access-Control-Allow-Origin: https://auth.oonn.me
Access-Control-Expose-Headers: Content-Length, Content-Range, ETag, DAV, Allow,
                               Retry-After, Last-Modified, WWW-Authenticate
Vary: Origin
```

`Vary` 是合并写入，不会覆盖下游已有值。

明确不加的东西：没有 `Access-Control-Allow-Credentials`（onme 用 `credentials: "omit"` + 手工 `Authorization`，不需要，按最小权限不加）；没有 `*`；Origin 精确比对，不反射任意 Origin，不做后缀匹配，`https://auth.oonn.me.evil.example`、`http://auth.oonn.me`、带端口的、大小写变体一律不认。Origin 不在白名单时一个 `Access-Control-*` 头都不给，预检也不短路，直接落回原有 200 OPTIONS 语义。

非 DAV 路径（Folder 自身 API/UI）行为不变，没有全站 CORS。

`/dav`、`/webdav` 两个挂载点同样处理，判断沿用现有 `isDavPath`。

## If-None-Match 结论

原实现**忽略**这个头：PUT 分支完全不读 `If-None-Match`，带 `*` 上去会照常覆盖已有文件。这不会让 onme 上传直接失败，但会让「只创建不覆盖」的语义失效——重传会把已有备份静默盖掉，这比报错更难查。

已按 RFC 7232 最小修复：`ifNoneMatchStar(event)` 只认字面量 `*`，目标已存在时返回 **412 Precondition Failed**，不存在时正常创建（201）。不存在时仍是 201、覆盖式 PUT（不带该头）仍是 204，行为不变。带具体 ETag 列表的情况没有实现，现有 DAV 客户端不用，写明在此。

## 测试

```
node --import tsx --test --test-concurrency=1 server/utils/webdav.test.ts \
  server/utils/dav-cors.test.ts server/utils/dav-acceptance.test.ts
```

- 三个文件合计 **34 pass / 0 fail**（webdav.test 5 + dav-cors.test 10 + dav-acceptance 19）
- 新增 `dav-cors.test.ts` 10 个用例：白名单精确匹配（含 9 种恶意/近似 Origin 反例）、双挂载预检 204 且 9 个方法 + 7 个必需请求头 + Max-Age + 三个 Vary 项齐全、非白名单预检无任何 ACAO、白名单 Origin 无 request-method 时回落到普通 200 OPTIONS、成功请求（PUT/GET/PROPFIND/DELETE）带 ACAO + Vary + Expose-Headers、401/404/412 错误响应同样带 CORS、非白名单来源的普通请求无 CORS、非 DAV 路径无 CORS、`If-None-Match: *` 的 201/412/204 三种情形、普通响应不被注入 Vary

全量 `pnpm test`（65 个文件）：**56 个文件通过，9 个文件失败**。这 9 个失败（`app/utils/confirm-dialog`、`app/utils/file-loading`、`app/utils/view-mode`、`server/utils/sync-p3`、`server/utils/dav-password`、`server/utils/security-boundaries`、`server/utils/auth-flow`、`server/storage/drivers/p2`、`server/utils/file-download`）在**未改动的 `origin/main` 上完全相同地失败**，已用 pristine worktree 逐个跑过对照。原因是这些文件依赖 `~~` / Nuxt auto-import 解析，而本 worktree 没有 `.nuxt`（`nuxt prepare` 未跑）。属于环境缺失，不是本次改动的回归。

类型检查：仓库的 `tsc` 依赖 `.nuxt/tsconfig.server.json`，本 worktree 无 `.nuxt`，无法跑官方类型检查命令。退路是用 `tsc --noEmit --strict` 直接检查两个改动文件：报错全是 `Cannot find name`（Nitro auto-import 未定义），和 codebase 其余文件同质；两个文件内**没有任何非 auto-import 类错误**。

## 本地往返（合成数据）

本地起 `node:http` 服务走真实 `handleDav` + 真实中间件逻辑，后端是 `MemoryKv` + `MemoryDriver`，凭据是当场生成的合成 user/pass（非真实密码，未连接任何线上端点）：

| 步骤 | 状态码 | CORS |
| --- | --- | --- |
| OPTIONS 预检（Origin + ACRM: PUT） | 204 | ACAO + 3 项 Vary + Max-Age 86400 + 9 方法 |
| PUT（Origin + `If-None-Match: *`） | 201 | ACAO + Vary + Expose |
| 重复 PUT（`If-None-Match: *`） | 412 | ACAO + Vary + Expose |
| GET | 200 | ACAO + Vary + Expose，`Content-Length` 39 |
| GET 无认证 | 401 | ACAO + Vary + Expose |
| GET 他人 Origin | 200 | 无任何 CORS 头 |
| DELETE | 204 | ACAO + Vary + Expose |
| DELETE 后 GET | 404 | ACAO + Vary + Expose |
| GET /api/files（非 DAV） | 401 | 无任何 CORS 头 |

GET 取回内容与 PUT 写入逐字节一致。

## 未验证项

- 浏览器真实预检行为：本地只用 HTTP 客户端按预检语义构造请求，没有跑真实浏览器。最终判定要等协调员在 `box.oonn.me` 上用线上页面确认
- onme 导出页的真实端到端往返：本线不碰 onme 仓库、不连生产，未验证
- 线上实际响应：按 brief 由协调员做，本线只做本地
- `If-None-Match` 传具体 ETag 列表的行为：未实现，未测
- 官方 `pnpm test` 全绿与 `nuxt typecheck`：需要先 `nuxt prepare`，本 worktree 磁盘/依赖条件不满足，未跑
- 部署后的 Cloudflare 边缘行为（例如边缘是否另有 CORS 覆盖）：未验证

DONE
