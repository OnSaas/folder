# REPORT: Folder WebDAV CORS for onme (auth.oonn.me)

## 修复三：CI 里中间件测试 500（commit 5a8bc93 之后）

### 现象

`5a8bc93` 推 main 后 Actions run `51067689564` 的 Test 步骤失败、Deploy 被跳过。结果 662 pass / 4 fail，4 个全是 `server/middleware/dav.test.ts` 的子测试（第 2–5 个），报错 `500 !== 204` / `500 !== 200`。本地同一文件 5/5 通过。

### 根因

CI 日志里 h3 打出了具体的错误栈，不是猜的：

```
# [h3] [unhandled] TypeError: Invalid URL
#   cause: TypeError: Invalid URL
#       at g.getRequestURL (.../server/middleware/dav.test.ts:47:37)
#       at Object.handler (.../server/middleware/dav.ts:4:16)
#       at .../node_modules/.pnpm/h3@1.15.11/node_modules/h3/dist/index.mjs:2017:31
#   code: 'ERR_INVALID_URL',
#   input: '/dav/test.authbackup'
```

测试里手写的 `getRequestURL` stub 是 `(event) => new URL(event.req.url)`。这个写法默认 `event.req` 是 fetch `Request`、`.url` 是绝对 URL。两个环境解析到的是**两个不同大版本的 h3**：

| 环境 | h3 版本 | `event.req` | `.url` |
| --- | --- | --- | --- |
| 本 worktree（最小 node_modules） | 2.1.2 | fetch `Request` | `https://box.test/dav/test.authbackup` |
| CI（`pnpm install` 全量依赖 + `nuxt prepare`） | 1.15.11（Nuxt 3 的副本） | Node `IncomingMessage` | `/dav/test.authbackup` |

h3 1.x 里 `event.req` 的 getter 返回 `event.node.req`（`IncomingMessage`），URL 是相对路径，`new URL('/dav/...')` 抛 `ERR_INVALID_URL`；h3 把未处理的异常统一成 500。于是中间件第一行 `getRequestURL(event)` 就炸，四个子测试全部拿到 500。`pnpm-lock.yaml` 同时锁着 `h3@1.15.11`（Nuxt 3 依赖）和 `h3@2.0.2`（其他依赖），本地这台机器的 `node_modules` 是手工最小集（只有 h3 2.1.2），所以两边对不上。

一句话：**手写 stub 固化了 h3 2.x 的 event 形状，CI 用的是 h3 1.x。产品代码没问题，问题在测试的替身。**

### 验证

磁盘上 `/tmp/npmcache-ente2/_npx/.../node_modules/h3` 正好是一份真实的 h3 1.15.11。把它作为测试的 `h3` 解析目标，原测试在本地复现出与 CI 逐字相同的失败：

```
#   code: 'ERR_INVALID_URL', input: '/dav/test.authbackup'
    not ok 2..5  (500 !== 204 / 500 !== 200)
# pass 1 / fail 4
```

以及两个版本下 `event.req` 的实测差异：

```
h3 2.1.2 : {"ctor":"Request","url":"https://box.test/dav/test.authbackup"}
h3 1.15.11: {"ctor":"<IncomingMessage>","url":"/dav/test.authbackup"}
```

### 修复

`server/middleware/dav.test.ts` 里所有 h3 auto-import 的 stub 改成**真实 h3 导出**，不再手写替身：

```ts
g.getRequestURL = (event) => h3GetRequestURL(event);
g.getHeader = (event, name) => h3GetHeader(event, name);
g.setResponseHeader = (event, name, value) => h3SetResponseHeader(event, name, String(value));
g.getResponseHeader = (event, name) => h3GetResponseHeader(event, name);
g.setResponseStatus = (event, status) => h3SetResponseStatus(event, status);
g.sendNoContent = (event, code) => h3SendNoContent(event, code);
g.readRawBody = (event) => h3ReadRawBody(event, false);
g.defineEventHandler = h3Handler;
g.getMethod = (event) => h3GetMethod(event);
```

这样测试用的是「事件自身携带的真相」，h3 用哪个大版本都能正确取值，`sendNoContent` 也从手写 `new Response(null)` 换成真实实现（staged 头合并语义一致）。产品代码 `server/middleware/dav.ts` 未改动：它在两个版本下都正确。

同一份修复在两个版本下都跑：

| 条件 | 修复前 | 修复后 |
| --- | --- | --- |
| h3 1.15.11（CI 条件） | 1 pass / 4 fail，`ERR_INVALID_URL` + `500 !== 204` | 5 pass / 0 fail |
| h3 2.1.2（本 worktree） | 5 pass | 5 pass |

## 修复二：预检 302 短路（commit 0f18353 之后）

### 现象

`0f18353` 合并部署后，线上实测：

```
OPTIONS https://box.oonn.me/dav/test.authbackup
Origin: https://auth.oonn.me
Access-Control-Request-Method: PUT
→ 302 Location: /auth/signin
```

CORS 头齐全（Max-Age、Allow-Methods、Allow-Headers、Vary 都在），但状态码是 302，浏览器预检遇到重定向直接判失败。

### 根因

`server/middleware/dav.ts` 里预检分支写成了 `if (davCorsPreflight(event)) return;`。`davCorsPreflight` 已经把 204 和全部 CORS 头写到 event 上并返回 `true`，但中间件返回的是 `undefined`。

Nitro/h3 的中间件是 composable 的：某一层返回 `undefined` 表示「我没处理，继续往下走」。于是请求继续命中页面路由，未登录的页面逻辑发出 302 `/auth/signin`，这个重定向覆盖了 event 上暂存的 204。h3 只会把 event 上 staging 的**头**合并进最终响应，**状态码**由最后返回响应的那一层决定，所以 CORS 头留下来、状态被换掉——正好对上线上看到的「头齐全 + 302」。

第一版测试抓不到这个问题，因为 `dav-cors.test.ts` 的 `dav()` 是把中间件逻辑抄了一份，抄的版本自己写死了 `return { status: event.status, ... }`，没有经过 h3 的 composable 调度，也没有下游 handler。

### 修复

`server/middleware/dav.ts` 预检分支改为真正的空响应短路：

```ts
if (davCorsPreflight(event)) return sendNoContent(event, 204);
```

选 `sendNoContent(event, 204)` 而不是手写 `new Response(null, { status: 204, headers })`：仓库既有风格是直接用 h3 的 auto-import 全局函数（`server/middleware/legacy-sync.ts` 的 `sendRedirect`、`server/utils/webdav.ts` 的 `readRawBody` 都是这样），`sendNoContent` 是 h3 2.1.2 的正式导出（`const sendNoContent = (_, code) => noContent(code)`），配 Nitro auto-import 可直接用。它返回 `HTTPResponse`，h3 在 `prepareResponse` 里会把 event 上 staging 的 204 状态与全部 CORS 头合并进去，头不会丢。

### 新测试

新增 `server/middleware/dav.test.ts`（5 个用例），不走 helper，而是把**真实中间件**当作 h3 的一层 layer，挂在一个会发 302 `/auth/signin` 的下游 handler 前面，用真实 `createApp` + `toWebHandler` 跑：

| 用例 | 断言 |
| --- | --- |
| 中间件可作为 handler 加载 | `typeof default === "function"` |
| 白名单预检 204 且不到达下游 | `/dav`、`/webdav` 两个挂载点 status 204、无 `location`、下游调用计数 0 |
| 短路响应保留完整 CORS 头 | ACAO、Methods、Headers、Max-Age 86400、三个 Vary 项、无 Allow-Credentials |
| 非白名单预检不带任何 CORS 头 | 走 `handleDav` 的普通 OPTIONS，200 + `DAV: 1`，无 `Access-Control-*` |
| 非 DAV 路径完全交给下游 | `/auth/signin`、`/api/files`、`/davx/a.txt` 均下游处理，无 CORS |

有效性验证：把 `server/middleware/dav.ts` 换回 `0f18353` 的版本重跑，新测试报 `302 !== 204` 失败（2 fail / 3 pass）；换回修复版全绿。即这个测试确实能抓住这类问题。

Nitro auto-import 在纯 `node --test` 下不存在，测试沿用仓库既有做法，在 `globalThis` 上装 stub。这些 stub 现在全部直接转调真实 h3 导出（见「修复三」），不再手写等价壳。

## 根因

onme 导出页在浏览器里直接对 `https://box.oonn.me/dav/<filename>` 做 WebDAV 备份/恢复。跨源 PUT 带 `Authorization`、`Content-Type`、`If-None-Match`，属于需要预检的请求。

线上 `OPTIONS https://box.oonn.me/dav` 回了 200 和 `Allow`、`DAV: 1`，但没有任何 `Access-Control-Allow-*` 响应头，浏览器因此在预检阶段拦截，页面看到的就是 endpoint unreachable / blocked by CORS。

选型按 brief：Folder 侧加 CORS 白名单，只放 `https://auth.oonn.me`，不做 onme Worker 代理，不动 onme 仓库。

## 改动文件

| 文件 | 改动 |
| --- | --- |
| `server/utils/webdav.ts` | 新增 CORS 常量与 `davCorsOrigin` / `applyDavCors` / `davCorsPreflight` / `ifNoneMatchStar`；PUT 补 `If-None-Match: *` 前置条件 |
| `server/middleware/dav.ts` | 预检短路（返回 `sendNoContent(event, 204)` 而非裸 `return`）+ try/catch 包住 `handleDav`，成功与抛错两条路径都调用 `applyDavCors` |
| `server/middleware/dav.test.ts` | 新增 5 个中间件层用例：把真实中间件挂进真实 h3 app，下游放 302 重定向，验证预检真短路（修复二新增） |
| `server/utils/dav-cors.test.ts` | 新增 10 个 CORS 单测（新建文件，沿用 `dav-acceptance.test.ts` 的 harness 风格） |
| `package.json` | 把两个新测试文件加进 `test` 脚本 |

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

DAV 相关五个文件（修复二之后）：

```
node --import tsx --test --test-concurrency=1 server/utils/webdav.test.ts \
  server/utils/dav-acceptance.test.ts server/utils/dav-cors.test.ts \
  server/utils/dav-password.test.ts server/middleware/dav.test.ts
```

- 五个文件合计 **55 pass / 0 fail**（webdav.test 5 + dav-acceptance 19 + dav-cors 10 + dav-password 16 + middleware/dav 5）
- 新增 `dav-cors.test.ts` 10 个用例：白名单精确匹配（含 9 种恶意/近似 Origin 反例）、双挂载预检 204 且 9 个方法 + 7 个必需请求头 + Max-Age + 三个 Vary 项齐全、非白名单预检无任何 ACAO、白名单 Origin 无 request-method 时回落到普通 200 OPTIONS、成功请求（PUT/GET/PROPFIND/DELETE）带 ACAO + Vary + Expose-Headers、401/404/412 错误响应同样带 CORS、非白名单来源的普通请求无 CORS、非 DAV 路径无 CORS、`If-None-Match: *` 的 201/412/204 三种情形、普通响应不被注入 Vary
- 新增 `middleware/dav.test.ts` 5 个用例：见上一节表格。这批用例是唯一真正经过 h3 composable 调度的测试，也是唯一能抓住「预检返回 undefined 被 302 覆盖」的测试

全量 `pnpm test`（66 个文件，含新增的中间件测试）：**647 pass / 4 fail**。4 个失败是 `app/utils/confirm-dialog`、`app/utils/file-loading`、`app/utils/view-mode` 三个前端文件和 `server/mcp/mcp.test.ts`。同一份命令在**未改动的 `origin/main` 上结果完全相同**（642 pass / 4 fail，同样这 4 个），diff 只有新增的 5 个用例，已用 `git stash` 前后对照跑过。前三个是 `.nuxt` 缺失导致的环境问题；`server/mcp/mcp.test.ts` 是并发下的既有 flake——单独跑该文件是通过的。都不是本次改动的回归。

修复三之后再跑一遍（本 worktree 现在是最小 node_modules + h3 2.1.2）：五个 DAV 文件逐个跑是 webdav 5/5、dav-acceptance 19/19、dav-cors 10/10、middleware/dav 5/5，`dav-password.test.ts` 因 `~~` 别名解析失败（下段解释，给上临时 tsconfig 后 **16 pass / 0 fail**），合计 **55 pass / 0 fail**。全量 `pnpm test` **542 pass / 14 fail**，把同一份改动用 `git stash` 撤掉后**数字完全相同**（542 pass / 14 fail，失败的也是同一批），失败集中在 `~~` 别名、`.nuxt` 缺失和 `security-boundaries` / `sync-p3` 这类依赖全量依赖的文件，全部是环境差异，不是回归。CI 的条件（全量依赖 + `nuxt prepare`）本机磁盘装不出来（仓库只有 20G、已用 95%），所以用 h3 1.15.11 单独复现 CI 条件，见「修复三」。

`dav-password.test.ts` 直接 `import("~~/server/api/...")`，本 worktree 无 `.nuxt` 时 `~~` 别名解析不了。用一份临时 tsconfig（`paths: { "~~/*": ["<repo>/*"] }`，放在 `/tmp`，未进仓库）指向仓库根后 **16 pass / 0 fail**，证明失败只是别名缺失。

类型检查：仓库的 `tsc` 依赖 `.nuxt/tsconfig.server.json`，本 worktree 无 `.nuxt`（`node_modules` 只有 h3/tsx/typescript/ulidx 等测试所需的最小集，`nuxt` 根本不在，`nuxt prepare` 跑不了），无法跑官方类型检查命令。退路是用 `tsc --noEmit --strict` 直接检查改动文件：报错全是 `Cannot find name`（Nitro auto-import 未定义），和 codebase 其余文件同质；改动文件内**没有任何非 auto-import 类错误**。eslint 同样未安装，没能跑。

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

修复二中用真实 h3 app（`createApp` + `use(middleware)` + `toWebHandler`，下游放一个发 302 `/auth/signin` 的 handler）复跑了线上那条请求：

| 版本 | status | location | 下游 handler 调用次数 | CORS 头 |
| --- | --- | --- | --- | --- |
| `0f18353`（修复前） | 302 | `/auth/signin` | 1 | 齐全但状态被覆盖，与线上实测一致 |
| 修复后 | 204 | 无 | 0 | 齐全，状态保住 |

## 未验证项

- 浏览器真实预检行为：本地只用 HTTP 客户端按预检语义构造请求，没有跑真实浏览器。最终判定要等协调员在 `box.oonn.me` 上用线上页面确认
- 修复后 `box.oonn.me` 的线上实测：按 brief 由协调员在合并部署后做，本线不部署、不碰生产
- Nitro 自身的 middleware 调度与裸 h3 `app.use` 是否逐字一致：测试用的是 h3 2.1.2 的 `createApp`，Nitro 在其之上另有包装，未逐一核对；但「返回 undefined 继续往下走」这条语义两者一致，线上 302 也是这么来的
- onme 导出页的真实端到端往返：本线不碰 onme 仓库、不连生产，未验证
- `If-None-Match` 传具体 ETag 列表的行为：未实现，未测
- 官方 `pnpm test` 全绿与 `nuxt typecheck`：需要先 `nuxt prepare`，本 worktree 磁盘/依赖条件不满足，未跑
- 部署后的 Cloudflare 边缘行为（例如边缘是否另有 CORS 覆盖）：未验证

DONE
