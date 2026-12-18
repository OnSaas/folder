# 安全审计修复交付

分支为 `task/audit-security`。本次工作在该 worktree 内完成，未部署，未访问或修改生产数据、KV、D1 或同步任务。保留 `folder-sync`，未修改同步引擎或文件删除流程

## S2 出站地址校验

- `server/utils/ssrf.ts` 在出站前检查 DNS。空响应、解析失败、任一私网或保留地址均拒绝。Node 使用系统解析器，Workers 通过固定的 Cloudflare DNS HTTPS 端点查询 A 和 AAAA。每次跟随重定向前重新检查，允许跨源跳转的调用继续剥离认证头。OneDrive、Google 和在线令牌服务的固定首跳也走检查
- `server/storage/drivers/s3.ts` 对生成下载签名 URL 的主机同样执行校验。`server/storage/drivers/gdrive.ts` 将媒体跳转校验错误传给调用方。现有 WebDAV、OpenList API 和 OpenList `raw_url` 共享出站检查
- 相比审计建议，本次保留平台 Fetch 连接方式。DNS 验证和底层连接分别解析主机，未固定连接 IP，生产出站隔离和真实重绑定防护未验证

## S3 对象路径

- `server/utils/object-path.ts` 将 URL 路径按段解码一次，拒绝编码分隔符和无效转义。JSON、已解析的查询参数、对象 ID 和驱动使用原始对象键，可用字面量 `%2F` 或 `%5C` 命名。反斜线、独立的点段和控制字符均拒绝
- `server/utils/state-folder.ts`、`server/utils/mounts.ts`、`server/utils/db.ts` 以原始键判定根级系统命名空间，改名、复制及移动使用单段名称校验。挂载列表、下载、删除、建目录及上传端点共用挂载路径校验。`app/pages/mount/[...slug].vue` 通过查询参数传递 Unicode 上传路径
- `server/utils/webdav.ts`、`server/storage/drivers/webdav.ts`、`server/routes/preview/[...path].ts` 和 `server/routes/upload/[id]/[action]/[...pathname].ts` 校验 URL 入口和 DAV Destination。`shared/utils/helper.ts` 与 `app/utils/file-menu.ts` 逐段编码预览链接
- `server/storage/drivers/r2.ts`、`types.ts` 让原生 R2 接收原始键，NuxtHub 适配层转义字面百分号。索引文件的预览、下载和 DAV/MCP 读取优先读原始键，缺失时才尝试旧映射。旧映射限制在同一桶和普通命名空间，排除会改变路径分段的别名。写入、覆盖和删除按原始键操作。兼容入口涉及 `server/api/files/download/[id].ts` 和 `server/mcp/files.ts`

## S4 MCP 权限和密钥显示

- `server/mcp/keys.ts`、`server/middleware/mcp.ts` 与 `server/storage/types.ts` 定义三档权限。读取档允许只读工具，读写档另外允许文件写操作，完整权限包含 DAV 密码管理及其他管理操作。新建默认读取档，存量无权限字段的密钥保留完整权限
- `server/api/user/mcp-keys/index.ts` 和 `[id].ts` 的集合响应只返回元数据和掩码。单条读取要求网站会话并带 `Cache-Control: no-store`。`app/components/McpSettings.vue` 和中英文语言文件增加档位选择、列表展示及单条明文查看和复制
- 和原审计建议的仅创建时展示有区别。按 Roye 的兼容要求保留单条查看与复制，保留 WebDAV 设置中的密码复制。短时重新认证和会话级撤销属于后续审计范围

## S5 密钥轮换

- `server/utils/storage-secret.ts`、`nuxt.config.ts`、`.env.example` 增加带密钥 ID 的 AES-GCM 密文和只读历史密钥配置。`server/mcp/keys.ts` 对 MCP HMAC 验证值记录密钥 ID。`server/utils/dav-credentials.ts` 使用同一解密配置，DAV 旧哈希继续可验证
- 设置独立的 `NUXT_STORAGE_SECRET` 后，可把原存储密钥或原会话回退密码加入 `NUXT_STORAGE_SECRET_PREVIOUS` 的 JSON 字符串数组。旧格式会尝试当前及历史密钥，有 ID 的密文按 ID 读取，新写入使用当前密钥。没有独立密钥时保留会话密码回退，并在首次使用时记录一次告警
- 提供并测试 `reencryptSecret` 和 `reencryptMcpKey`。调用方可以对单条现有记录转换后写回，MCP 密文和验证值一同更换。旧数据可直接读取，无需上线前停机批改。历史密钥需保留到相关记录完成重加密
- 相比审计建议，无独立密钥时保留兼容回退，未修改会话有效期或撤销机制

## S6 每条凭据独立存储

- `server/repositories/user.ts` 将 MCP、DAV 记录与启停状态、删除标记存到独立 KV 键。会话账户查找和语言偏好继续使用用户资料，相关调用在 `server/utils/owner.ts`、`server/api/user/dav.get.ts`、MCP 中间件及 DAV 路由。中英文 DAV 设置提示明确用户名仅供客户端配置
- 双读旧文档和独立记录，已独立记录优先，删除标记优先于两者。旧 DAV 单密码和哈希读取保留，旧文档里的凭据作为回退留存。凭据的修改和撤销不写整份用户文档，旧的偏好快照写回也无法覆盖独立状态。禁用状态与可编辑记录分离，其他字段更新不会改写启停状态
- 采用兼容的逐键 KV 操作。跨区域读和列表可见性仍受 KV 传播影响，旧请求可能短时看到旧状态。同一状态键的并发操作没有跨 isolate 的事务保证。 [Cloudflare KV 读取与缓存说明](https://developers.cloudflare.com/kv/api/read-key-value-pairs/)

## T3 验证

- `server/utils/security-boundaries.test.ts` 的 6 个用例已加入 `package.json`。覆盖出站拒绝、Workers DNS、DAV 和 R2 路径、实际 H3 MCP 中间件和密钥接口、会话及存储密钥轮换、以及过期偏好快照与撤销并发。MCP 路由测试使用测试会话和内存 KV
- 更新 `server/storage/drivers/{contract,extra,openlist,p2,s3}.test.ts` 和 `server/utils/{dav-acceptance,dav-password,sync-p3}.test.ts`、`server/telegram/telegram.test.ts` 中受新契约影响的断言和外部端点替身
- `pnpm test` 通过 633 项，失败 0 项。`pnpm build` 通过。生产 Workers 的 DNS 和 KV 传播未作实时验证
