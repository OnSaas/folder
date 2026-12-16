# 页面层次整理

- 分支 `task/page-polish`，基线 `878a901`（当前 `origin/main`）。开发中 main 又前进了 7 个提交，本分支已快进跟上，没有把功能合进 main，也没有部署。
- 只改界面、文案和中英文文案。同步引擎、存储驱动、保留规则、WebDAV 认证和自动清除判断都没有改。

## 各页

- 设置：分区标题带图标。通用、WebDAV、存储、保留、自动清除和同步默认都收成等高行，每行是图标、名称和控件。长说明收进 ⓘ。存储是并列的扁卡片：类型图标、状态点、名称、三点菜单、用量条。只有主存储有配额，其他存储只显示已用或「—」，不编造百分比。WebDAV 密码仍在弹层里创建和修改；列表行是状态点、备注、相对时间和操作。Cron 表达式留在编辑表单和提示里，卡片上只写「定时」。
- 同步：任务是并列卡片。来源到目标、模式、计划和文件夹范围用图标和短徽章。运行中是状态点加一条不表示百分比的活动条；任务接口没有进度数字，所以没有假百分比。运行记录是状态点、相对时间、数量徽章，错误收在可展开的一行里。
- 回收站：顶栏是数量和合计大小。列表行用类型图标。选中后出现实心「永久删除」，「清空」保持描边按钮。合计只加当前列表里的 `file.size`。
- 首页、最近、收藏：空状态是一个图标加一行字。最近按今天、昨天、更早分组，分组不改变原有的范围选择下标。列表里名称是主信息，大小和时间是次信息，类型是图标。表头列宽跟着最新 main 的菜单对齐。
- 登录、文件信息和预览：密码框去掉占位说明。信息行是图标、标签、值。类型用文件种类名称，不再显示 MIME。窄屏预览改为上下排列。
- 全局：按钮用短名词。状态是名称前的小圆点，细节在悬停里。一周内用相对时间，更早才显示日期。减少动效时，同步活动条铺满并降低透明度，避免停成一段假进度。

跟上 main 时保留了列表点击规则、`FileMoreMenu` 和移动端菜单定位。保留规则不可用时，状态点的提示区分「在回收站」和「文件夹不存在」，页面上不再铺说明段落。

## 文案

相对 `878a901` 的叶子字符串字符数：英文 8348 → 6522（−1826），中文 3182 → 2567（−615）。两边键一致，各 444 个。

删除且没有引用：`auth.passwordPlaceholder`、`file.contentType`、`mount.readOnlyHint`、`retention.bytes`、`retention.disabled`。

新增：`empty.recent`、`empty.favorites`、`empty.trash`、`settings.typeR2`、`operations.errorCount`、`time.now`、`time.minutesAgo`、`time.hoursAgo`、`time.daysAgo`、`time.inMinutes`、`time.inHours`、`time.inDays`、`groups.today`、`groups.yesterday`、`groups.earlier`。

没有删除 `operations.status.*`、`operations.event.*`、`kinds.*`、`settings.status*`、`operations.folderMissing`、`operations.folderLoadError`、`retention.runConfirm`、`retention.removeConfirm`、`groups.*` 这类动态前缀。

## 验证

| 检查 | 结果 |
| --- | --- |
| `npm test` | 324 通过，0 失败，72 个套件。含本分支 2 个相对时间测试。基线上一次报告是 322。 |
| `npm run lint` | 失败。仓库没有 `eslint.config.*`，ESLint 9 无法启动。main 上同样失败，没有新增配置。 |

浏览器在本机 `http://127.0.0.1:4747` 上走完登录、首页打开 `笔记.txt` 再关闭、图标选中（1280 和 390 都变成 `aria-pressed` 且行高亮）、最近、收藏、回收站选中后的「永久删除」和「清空」、清空确认后取消（条目还在）、同步任务的运行历史、设置里的存储、WebDAV 和保留。文档没有横向溢出：1280 与 390 的 `scrollWidth` 都等于视口。设置在 390 上的分区导航在自己的横条里滚动，不把页面撑宽。

截图在 `shots/`。数据是本地 Hub 里的样例，不是生产 KV，也没有跑生产同步。

| 文件 | 内容 |
| --- | --- |
| `signin-1280.png` | 登录。锁图标，没有占位说明。 |
| `home-1280.png`、`home-390.png` | 首页列表。名称、大小、相对时间、类型图标。 |
| `preview-1280.png`、`preview-390.png` | `笔记.txt` 的信息行。窄屏上下排列。 |
| `recent-1280.png`、`recent-390.png` | 最近，分组「今天」。 |
| `favorites-1280.png`、`favorites-390.png` | 收藏里的「备忘」。 |
| `trash-1280.png`、`trash-390.png` | 2 项，合计 0 Bytes。选中后实心永久删除、描边清空。 |
| `trash-confirm-1280.png` | 清空确认。随后取消，条目仍在。 |
| `sync-1280.png`、`sync-390.png` | 任务「备份到示例盘」和一条运行记录。 |
| `sync-history-1280.png` | 运行历史里的进行中记录。 |
| `settings-storage-1280.png`、`settings-storage-390.png` | 主存储和「示例盘」。 |
| `settings-dav-1280.png`、`settings-dav-390.png` | WebDAV 地址和密码行「本机」。 |
| `settings-retention-1280.png`、`settings-retention-390.png` | 保留规则空状态。 |

## 样例数据的限制

本地 Miniflare 在当前 main 上不能完成带内容的写入和同步收尾：`putJson` 的条件头无法被序列化，改成对象条件后又会拒绝带引号的 ETag。这些都属于现有同步存储层，本分支没有改它们。因此样例文件和文件夹大小都是 0，回收站合计显示 0 Bytes，并且少算了大小为 0 的文件夹。同步任务停在 `running`，`lastRunAt` 为空，卡片时间是「—」，活动条不表示百分比。运行历史只有一条扫描中的记录，没有错误明细可以折叠。存储「示例盘」是一个不会连通的 S3 占位，用量显示「—」。
