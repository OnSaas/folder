# 存储类型图标

实现提交 `f0a971018f54d57810f6f4412b4181642ad61330`。本报告和截图随其后的提交一并推送。

| 存储类型 | Lucide 图标 |
| --- | --- |
| R2（System） | `lucide:server` |
| S3 | `lucide:database` |
| WebDAV | `lucide:plug` |
| OpenList | `lucide:list-tree` |
| OneDrive | `lucide:cloud` |
| Google Drive | `lucide:folder-sync` |
| 未知或空类型 | `lucide:hard-drive` |

采用简报建议的映射，已在已安装的 `@iconify-json/lucide` 中核实全部图标。

## 改动文件

- `app/utils/storage-icon.ts` 导出图标映射和回退函数
- `app/components/StorageManager.vue` 为卡片使用带暖橙圆角底衬的统一图标，保留类型提示。添加流程第一步改为可用键盘操作的图标列表，选中项显示橙色边框、底色和右侧对号
- `app/utils/aside.ts` 和 `app/components/App/Aside.vue` 使用挂载项的存储类型生成桌面侧栏及移动抽屉图标
- `app/utils/storage-icon.test.ts`、`app/utils/aside.test.ts` 和 `package.json` 验证六类图标唯一性、Lucide 前缀、缺省回退及侧栏映射，并将新测试加入显式清单

## 验证

- `pnpm test` 通过，464 个测试、88 个套件，0 失败
- `pnpm build` 通过，生成 Cloudflare Worker 产物。构建日志包含重复导入、包体积及构建阶段 `sync:tick` 注册警告，产物包含该任务模块
- 仓库缺少 ESLint 平面配置。使用临时 Nuxt ESLint 配置检查修改的 Vue 和 TypeScript 文件并对比基线，新增错误为 0。`StorageManager.vue` 有 1 个既有 `no-explicit-any` 错误及 2 个既有属性顺序警告
- Chromium 在两种尺寸下核对六个卡片和五个侧栏挂载的 SVG、五个选项的图标及至少 44 px 的高度，并验证键盘选择、对号、下一步的禁用与启用及返回后保留选择

## 截图

| 视口 | 存储卡片 | 添加存储 |
| --- | --- | --- |
| 1280 × 900 | [storage-1280.png](shots-storage-icons/storage-1280.png) | [add-storage-1280.png](shots-storage-icons/add-storage-1280.png) |
| 390 × 844 | [storage-390.png](shots-storage-icons/storage-390.png) | [add-storage-390.png](shots-storage-icons/add-storage-390.png) |

截图使用本地构建产物预览，启动命令为 `pnpm exec wrangler dev dist/server/index.mjs --assets dist/public --local --ip 127.0.0.1 --port 4789 --compatibility-date 2024-11-27 --compatibility-flags nodejs_compat`。通过 Playwright 的 `page.route("**/api/**", …)` 在浏览器中注入样例数据。`/api/storages` 返回六条记录，主存储为 `id: "primary"`、`type: "r2"`，其余五条各用对应类型作为 ID 和挂载路径，全部启用且状态为 `ok`。`/api/_auth/session` 返回带 `zh-CN` 的样例用户，`/api/bucket` 返回 `size: 2450000000`。图标请求 `/api/_nuxt_icon/**` 交给本地服务处理。页面数据均为浏览器内构造的样例，未使用生产凭据或向生产服务写入数据。
