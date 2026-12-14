# Folder 2.0 — P2 存储交付报告

分支：`feat/folder-2.0-p2`（基于最新 origin/main）。范围按 P0P1 报告 §7/§8 的 P2 建议执行；全部改动限 server 层 + 测试 + 报告，未动生产数据、未建 Cloudflare 资源、未用真实凭据连外部网盘（全部 mock）。

## 1. 交付内容

1. **驱动能力模型补齐**（`server/storage/drivers/types.ts`）：`DriverCaps` 在现有字段基础上新增 `checksum` / `quota` / `deltaList` / `resumeUpload`；`StorageDriver` 新增可选方法 `checksum(path)`、`quota()`、`deltaList(prefix, since)`。统一文件引用沿用既有 `storageId + objectId/path`（`FileRecord.storageId` + `path`，挂载/传输 API 统一传 `storageId + path`），驱动内部处理各自路径/大小写/重名差异（未改动）。
2. **连接管理**：`StorageRecord` 新增 `enabled`（旧数据缺省视为启用，向后兼容）；`toPublicStorage` 返回 `enabled`；`assertStorageEnabled` 在挂载访问（`resolveMount`）与跨存储传输入口拒绝停用连接（503）。既有项核对：多同类型连接（storageList）、连接测试（`/api/storages/test`、`/api/storages/[id]/test`）、根目录（rootPrefix/rootFolderId）、只读模式（readOnly + assertWritable）、OAuth 授权刷新（OneDrive/Graph、GDrive token 自动刷新）均已存在且行为保留。
3. **跨存储复制/移动**（`server/utils/transfer.ts` + `/api/transfer`）：`action=move` 时先复制到目标，再验证目标（大小强制一致；同类型驱动且双方都暴露校验和时比对 checksum），验证通过才删除源；任何失败不删源。`copy` 语义不变。20MB 上限保留（413）。
4. **安全审计与修复**：
   - 新增 `server/utils/ssrf.ts`：外部 endpoint 校验（协议、URL 内嵌凭据拒绝、localhost/.local/.internal 类主机名拒绝、私网/链路本地/环回/元数据 IP 拒绝，含 169.254.169.254、CGNAT、ULA/link-local/IPv4-mapped）；主机名经可注入的 DNS lookup 解析，解析到私网即拒（防 DNS 重绑定基础能力）；保存/测试入口（`saveStorageFromBody`、`buildProbeDriver`）在写入前做含 DNS 的完整校验，驱动构造时做同步字面量校验，每次请求经 `safeFetch` 重新校验。
   - `safeFetch`：`redirect: "manual"`；重定向目标每次重新做 SSRF 校验；签名类请求（S3）跨域重定向直接拒绝（签名 URL 含派生凭证）；下载类（WebDAV/Graph/Drive content）跨域重定向剥离 authorization/cookie 等敏感头后才跟随，凭据不跨域泄露；非 GET/HEAD 遇 3xx 不跟随。
   - 外部凭据存储核对：沿用既有 AES-GCM（`v1.iv.ct`）加密 + 独立密钥 `NUXT_STORAGE_SECRET`（HKDF-SHA256 派生 AES-256-GCM 密钥，与 session 密码分离），未改动。
   - 脱敏：`toPublicStorage` 对 `config` 做敏感键 scrub（secret/password/token/credential/key 类键名）并只返回 `hasSecret`；核对了全部 `storages/*` 与 `mounts/*` API 响应，无明文凭据/token 字段。
5. **删除连接保护**：`DELETE /api/storages/[id]` 先检查同步任务，仍被 `targetStorageId` 引用时返回 409 并列出任务 ID，记录保留。

## 2. 逐驱动 caps 表（真实实现，未实现的如实标 false）

| caps | R2（主存储） | S3 | WebDAV | OneDrive | Google Drive |
|---|---|---|---|---|---|
| list | false | true | true | true | true |
| range | true | true | true | true | true |
| move | true | true（本期实现：copy+delete） | true | true | true |
| copy | true | true（服务端 CopyObject） | true | true | true |
| mkdir | false | true | true | true | true |
| presignGet / presignPut | false / false | true / true | false / false | false / false | false / false |
| multipart | true（平台） | true（UploadId 已支持） | false | false | false |
| checksum | true（httpEtag） | true（ETag，checksum() 去引号） | true（getetag） | true（eTag） | true（md5Checksum） |
| quota | false（无 API） | false（无通用 quota 接口） | false（RFC 4331 非必支持） | true（`/me/drive?$select=quota`） | true（`/drive/v3/about` storageQuota） |
| deltaList | false | false（ListV2 无变更游标） | false | false（delta API 未实现） | false（changes API 未实现） |
| resumeUpload | false | false（未实现 listParts 续传） | false | false（上传会话未实现） | false（resumable 未实现） |

`caps` 仅作执行策略与 UI 显隐依据（app 端当前未直接消费 caps 字段，server 端 `cachedList`/`relocateObject` 等按 caps 拒绝不支持操作）。

## 3. 安全审计结论

- SSRF：私网/元数据/内嵌凭据/危险主机名在保存、测试、构造、每次请求四层拦截；DNS 重绑定在能解析的环境（node:dns 可用）每次请求前解析拦截。**限制**：Cloudflare Workers 运行时无 `node:dns`，主机名解析校验在边缘退化为字面量 IP + 重定向目标校验（保存/测试入口若在可解析环境执行可拦截）。
- 危险重定向：跨域带凭据不可能发生（deny 或剥离敏感头）；重定向链每跳重新做 SSRF 校验，跳数上限 5。
- 凭据存储：AES-256-GCM + 独立密钥，密文格式 `v1.*`，核对无明文落 KV；API 只返 `hasSecret` + scrub 后的 config。
- 删除保护：被同步任务引用的连接不可删除（409 + 任务 ID）。

## 4. 测试

- 基线 84 个全部不回归；新增 `server/storage/drivers/p2.test.ts`（22 个）：caps 矩阵完整性与方法一致性、各驱动 checksum/quota（mock）、跨存储 move 成功删源 / 目标写入失败不删源 / 验证失败不删源 / 校验和不匹配中止 / 413 上限、SSRF 字面量与 DNS 重绑定拦截、跨域重定向 deny 与剥离凭据 strip、重定向到私网拦截、驱动构造拒内网 endpoint、脱敏 scrub、启停 503 与旧数据默认启用、删除被引用连接 409。
- `pnpm test`：**106 tests / 106 pass / 0 fail**。`pnpm build`：通过（exit 0）。
- `pnpm lint` 未跑：已知 main 分支即坏（缺 eslint.config），按简报不顺手大修。

## 5. 遗留与待拍板项

- `/api/user/dav.get.ts` 仍向已登录会话返回 DAV 明文密码（复制地址便利性 vs 泄露面）；本线只记录现状与风险，未改动行为，待 Roye 定。
- `deltaList` / `resumeUpload` 全驱动如实标 false，P3 同步如需增量游标再实现。
- Workers 边缘无 DNS 解析能力，主机名级重绑定防护依赖保存/测试时的解析环境；如需强保障可在保存时强制要求字面公网 IP 或引入 DoH 校验。
- DAV 启停开关仍未做（P0P1 待拍板项之一），不在本期范围。
- cron 触发器配额等 P0P1 遗留核查不变，仍待 merge 前确认。

## 6. 后续：去掉默认空间命名

路径/链接/面包屑不再携带默认空间名的重构见 [REPORT-FOLDER-NAMESPACE.md](./REPORT-FOLDER-NAMESPACE.md)（含路径前后对照表与影响面）。

DONE
