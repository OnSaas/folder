# Folder Google Drive 存储图标更换

日期：2026-12-17
分支：`task/gdrive-icon`（基于 `origin/main` `9938d27`）

## 图标映射

- 旧：`gdrive` → `lucide:folder-sync`
- 新：`gdrive` → `lucide:triangle`

理由：`triangle` 是 Google Drive 标志性的三角轮廓，线性描边与现有 `server` / `database` / `plug` / `list-tree` / `cloud` 同一套 Lucide 风格，暖纸橙配色随主题色变量自动继承。已核实图标存在于 `@iconify-json/lucide`，且与其它五种存储类型不重复。本地渲染检查中轮廓清晰，未使用 simple-icons 品牌 logo。

## 改动文件

| 文件 | 用途 |
| --- | --- |
| `app/utils/storage-icon.ts` | 将 `gdrive` 映射从 `lucide:folder-sync` 改为 `lucide:triangle`；存储卡片、添加存储类型列表、侧栏挂载统一跟随 |
| `app/utils/storage-icon.test.ts` | 新增 `gdrive` 明确映射为 `lucide:triangle` 的断言；其余互异、`lucide:` 前缀及回退断言保留 |
| `shots-gdrive-icon/desktop-storage-1280.png` | 存储页桌面 1280（含六种存储卡片与侧栏） |
| `shots-gdrive-icon/desktop-add-storage-1280.png` | 添加存储类型选择列表（含 Google Drive 新图标） |
| `REPORT-GDRIVE-ICON.md` | 本报告 |

`aside.test.ts` 中没有写死 `gdrive` 图标的断言，未修改。全仓 grep `folder-sync` 仅剩队列名、迁移脚本、历史报告及驱动测试名，无图标映射残留。

## 验证

- `pnpm test`：504 通过，0 失败（91 suites，201 test files）。
- `pnpm build`：通过，Nitro `cloudflare-module` 产物 2.85 MB（gzip 805 kB）。
- 预览截图：用 `wrangler dev dist/server/index.mjs --assets dist/public` 在 `127.0.0.1:4798` 起本地预览，Playwright 拦截本地同源请求注入样例数据，不写任何后端或生产数据：
  - 拦截 `/api/_auth/session` 返回本地登录态样例；
  - 拦截 `/api/storages` 返回六种存储样例（System/r2、Backblaze B2/s3、My WebDAV、OpenList、OneDrive、Google Drive/gdrive）；
  - 拦截 `/api/bucket` 返回样例用量，`/api/retention` 返回空数组，非 GET 请求返回空对象；
  - 拦截 `/api/_nuxt_icon/lucide.json` 用本地 `@iconify-json/lucide/icons.json` 按需返回图标。
  - 断言 Google Drive 卡片和添加列表选项渲染 `lucide:triangle` 路径，且存储卡片与添加选项各自图标互不相同。
- 未触碰存储驱动、凭据、同步逻辑、生产 KV、同步任务、D1；暖纸橙与老版项目图标未改。

## 提交

- 实现提交：`c74624a2cdcf32110569200ec550937898f09d46`
- 报告随后的单独提交见分支 HEAD；已 push `origin task/gdrive-icon`，未合并 `main`。
