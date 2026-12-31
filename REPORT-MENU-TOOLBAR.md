# Folder 共享菜单间距微调 + 移动工具栏两列网格对齐报告

- 基线提交：`6564683`（`origin/main`）
- 分支：`task/menu-toolbar-spacing`（未合并 `main`，未部署）
- 实现提交：`8d51066`（`8d51066ea3089875511fab61d754b107cd910b92`）
- 实测与截图环境：Chromium 深色模式（`dark`），`zh-CN`，移动端 `390 × 844` / `360 × 800`（coarse pointer / touch）与桌面端 `1280 × 900`（fine pointer）

---

## 一、根因分析

### 1. 共享菜单层纵向偏紧
1. **菜单项纵向内边距与粗指针最小高度过紧**：上一轮收紧后，`app/app.config.ts` 中 `select`、`dropdownMenu`、`contextMenu` 的 `variants.size.md.item` 设为 `px-2 py-1.5 text-sm gap-2`（桌面端行高 `32px`），`app/assets/css/main.css` 粗指针/移动端规则将 `[role="menuitem"]` / `[role="menuitemcheckbox"]` / `[role="menuitemradio"]` / `[role="option"]` 设为 `min-height: 2.5rem`（`40px`），导致齿轮菜单（设置 / 语言 / 主题 / 退出）每段纵向显得偏窄。
2. **分组容器上下内边距偏小**：三类共享菜单 `slots.group` 均为 `p-1 isolate`（上下左右均为 `4px`），面板顶底及分组分隔线（如「退出」上方 `divide-y` 分隔线）上下仅各有 `4px` 留白，段间呼吸感不足。

### 2. 移动工具栏两行边缘错位且右列布局切换偏挤
1. **行 1 与行 2 采用两套独立布局导致中缝错位 `35px`**：`app/components/App/FilesToolbar.vue` 在移动端（`< 640px`）中，行 1 使用单行 `flex`（`排序 flex-1 = 210px` + `筛选 44px` + `布局切换 88px` @390），行 2 使用等分 `grid-cols-2`（`新建 175px` + `上传 175px` @390）。行 1 左控件右缘在 `x=226`，行 2 左控件右缘在 `x=191`，上下两行既不同宽也不同列边缘。
2. **排序过宽留白、布局切换与筛选固定窄尺寸**：`Filter.vue` 被 `.folder-toolbar-icon-control` 固定为 `44 × 44px`，`ToggleButton.vue` 固定为 `2 × 44 = 88px`，剩余宽度全部给到 `SortFiles.vue`（`210px` @390，「修改时间」右侧出现大片空余），导致右侧布局切换偏窄、视觉重心偏右；而在无排序/筛选的挂载页（`/mount/*`），布局切换仅 `88px` 悬在右上角，未能与下方 `上传` 列对齐。

---

## 二、改动说明与改动文件

### 问题一：共享菜单层统一适度放宽纵向呼吸感（不撑宽面板）
- `app/app.config.ts`：
  - 在 `select`、`dropdownMenu`、`contextMenu` 三处共享主题中统一将 `slots.group` 从 `"p-1 isolate"` 调整为 `"px-1 py-1.5 isolate"`（面板及分组上下内边距 `4 → 6px`，水平内边距保持 `4px` 不变；分组间 `divide-y` 分隔线上下间距同步自然增至 `6px + 6px`），并同步 `slots.separator` 为 `"-mx-1 my-1.5 h-px bg-border"`。
  - `variants.size.md.item` 统一从 `"px-2 py-1.5 text-sm gap-2"` 调整为 `"px-2 py-2 text-sm gap-2"`（桌面端行高 `32 → 36px`）；`variants.size.sm.item` 同步从 `py-1` 调整为 `py-1.5`（`24 → 28px`）。水平 `px-2` 与 `gap-2` 未变，面板宽度零膨胀（排序下拉保持 `104px`，齿轮菜单保持 `100px`）。
- `app/assets/css/main.css`：
  - `@media (width < 640px), (pointer: coarse)` 中菜单角色（`menuitem` / `menuitemcheckbox` / `menuitemradio` / `option`）统一从 `2.5rem`（`40px`）调至 `2.75rem`（`44px`）。
- `app/components/AppContextMenuContent.vue`：
  - 文件菜单顶部快捷图标按钮桌面最小尺寸从 `min-h-8 min-w-8`（`32px`）同步至 `min-h-9 min-w-9`（`36px`），移动端/粗指针由 `[role="menuitem"]` 统一撑至 `44 × 44px`。

### 问题二：移动工具栏两列比例网格对齐，右列加宽向左挤
- `app/components/App/FilesToolbar.vue`：
  - 移动端（`< 640px`）外层改为两列比例网格 `grid-cols-[minmax(0,76fr)_minmax(0,99fr)] gap-2`（`@390` 左列精确 `152px`、间距 `8px`、右列精确 `198px`；`@360` 左列 `138.97px`、间距 `8px`、右列 `181.03px`），桌面端（`sm:`，`≥ 640px`）保持 `sm:ml-auto sm:flex sm:w-auto sm:flex-row sm:flex-wrap` 及子容器 `sm:contents` 不变。
  - `#leading`（排序）置于 `col-start-1`（无内容时 `empty:hidden` 不占位）；`#view`（筛选 + 布局切换）置于 `col-start-2`；`default` 插槽（如回收站删除/清空操作行）置于 `col-span-2` 占满整行宽；`#create`（新建 + 上传）使用相同 `grid-cols-[minmax(0,76fr)_minmax(0,99fr)] gap-2` 占 `col-span-2`，保证左列（排序/新建）与右列（筛选+布局切换/上传）严格同列等宽对齐。
- `app/assets/css/main.css`、`app/components/Filter.vue`、`app/components/ToggleButton.vue`：
  - 在 `@media (width < 640px)` 下为工具栏内 `.folder-toolbar-filter` 设 `flex: 33 1 0%; width: auto`（内部按钮 `width: 100%` 保持胶囊圆角与纯图标居中），为 `.folder-toolbar-toggle` 设 `flex: 62 1 0%; min-width: 0`，`ToggleButton.vue` 内两段按钮加 `flex-1 sm:flex-none` 均分胶囊宽度。
  - 首页有筛选时，右列内按 `33 : 62` 分配（`@390`：`筛选 66px + 8px + 布局切换 124px [2×62px] = 198px`；`@360`：`筛选 60.11px + 8px + 布局切换 112.92px [2×56.46px] = 181.03px`）；挂载页/回收站/最近/收藏无筛选时，`ToggleButton` 作为 `#view` 唯一弹性子项自动占满整个右列宽（`@390` `198px`、`@360` `181.03px`），与挂载页下方 `上传` 左右边缘完全对齐。
- `app/components/SortFiles.vue`：
  - 移动端方向切换按钮微调为 `w-10 max-sm:min-w-10!`（`40 × 44px`，桌面 `32px` 与粗指针平板 `44px` 不变），`<USelect>` 内边距微调为 `ps-2! pe-6!` + `trailing: 'pe-2 sm:pe-1.5'` + `trailingIcon: 'size-4 sm:size-5'`，确保左列收窄至 `152px`（`@390`）与 `138.97px`（`@360`）后，「修改时间」完整显示不截断。
- 单元测试更新：
  - `app/utils/menu-items.test.ts`：更新共享菜单 `px-1 py-1.5`、`py-2`（桌面 `36px`）、`2.75rem`（移动 `44px`）与快捷栏 `min-h-9` 断言。
  - `app/utils/files-toolbar.test.ts`：更新两列比例网格（`76fr / 99fr`）及右列 `33 : 62` 弹性比例断言。

### 改动文件列表
- `app/app.config.ts`
- `app/assets/css/main.css`
- `app/components/AppContextMenuContent.vue`
- `app/components/App/FilesToolbar.vue`
- `app/components/Filter.vue`
- `app/components/SortFiles.vue`
- `app/components/ToggleButton.vue`
- `app/utils/files-toolbar.test.ts`
- `app/utils/menu-items.test.ts`

---

## 三、改前 / 改后实测数值对比（Chromium 深色模式 `zh-CN`）

### 1. 共享菜单层实测（`390 × 844` 移动粗指针 & `1280 × 900` 桌面细指针）

#### 移动端 `390 × 844`（coarse pointer）

| 菜单 / 面板 | 改前 宽×高 (px) | 改后 宽×高 (px) | 改前 行高 (px) | 改后 行高 (px) | 改前 上下/左右内边距 (px) | 改后 上下/左右内边距 (px) | 方向 (`data-side`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 顶栏齿轮菜单（ProfileMenu） | `100 × 177` | **`100 × 201`** | `40` | **`44`** | `4 / 4` | **`6 / 4`** | `bottom` |
| 主题子菜单（浅色/深色/跟随系统） | `104 × 128` | **`104 × 144`** | `40` | **`44`** | `4 / 4` | **`6 / 4`** | `bottom` |
| 排序下拉面板（Sort Select） | `104 × 128` | **`104 × 144`** | `40` | **`44`** | `4 / 4` | **`6 / 4`** | `bottom`（对号靠右 `x=132..148`） |
| 新建下拉菜单（NewFile） | `126 × 88` | **`126 × 100`** | `40` | **`44`** | `4 / 4` | **`6 / 4`** | `bottom` |
| 文件三点菜单（含顶栏快捷钮） | `216 × 235` | **`236 × 271`** | `40`（快捷 `40×40`） | **`44`**（快捷 **`44×44`**） | `4 / 4` | **`6 / 4`** | `bottom` |

#### 桌面端 `1280 × 900`（fine pointer）

| 菜单 / 面板 | 改前 宽×高 (px) | 改后 宽×高 (px) | 改前 行高 (px) | 改后 行高 (px) | 改前 上下/左右内边距 (px) | 改后 上下/左右内边距 (px) | 方向 (`data-side`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 顶栏齿轮菜单（ProfileMenu） | `100 × 144.94` | **`100 × 168.94`** | `31.98` (`32`) | **`35.98` (`36`)** | `4 / 4` | **`6 / 4`** | `bottom` |
| 主题子菜单（浅色/深色/跟随系统） | `104 × 103.95` | **`104 × 119.95`** | `31.98` (`32`) | **`35.98` (`36`)** | `4 / 4` | **`6 / 4`** | `bottom` |
| 排序下拉面板（要求宽 `≤ 108`） | `104 × 103.95` | **`104 × 119.95`** | `31.98` (`32`) | **`35.98` (`36`)** | `4 / 4` | **`6 / 4`** | `bottom`（对号靠右 `x=830..846`） |
| 新建下拉菜单（含快捷键） | `175.58 × 71.98` | **`175.58 × 83.98`** | `32` | **`36`** | `4 / 4` | **`6 / 4`** | `bottom` |
| 文件三点菜单（含顶栏快捷钮） | `176 × 194.94` | **`196 × 230.94`** | `31.98`（快捷 `32`） | **`35.98`**（快捷 **`36`**） | `4 / 4` | **`6 / 4`** | `bottom` |

---

### 2. 首页工具栏实测（`390 × 844`、`360 × 800`、`1280 × 900`）

#### 移动端 `390 × 844`（内容宽 `358px`，coarse pointer）

| 控件 | 改前 (`x, y, w × h, right`) | 改后 (`x, y, w × h, right`) | 说明与断言核对 |
| --- | --- | --- | --- |
| 排序胶囊（Sort） | `x=16, y=144, 210 × 44, right=226` | **`x=16, y=144, 152 × 44, right=168`** | 左列行 1；方向钮 `40×44` + 下拉 `112×44`，「修改时间」`scrollWidth=56 <= clientWidth=56`（不截断） |
| 筛选胶囊（Filter） | `x=234, y=144, 44 × 44, right=278` | **`x=176, y=144, 66 × 44, right=242`** | 右列行 1 左；纯图标居中全胶囊（`radius=9999`） |
| 布局切换（View Toggle） | `x=286, y=144, 88 × 44, right=374` | **`x=250, y=144, 124 × 44, right=374`** | 右列行 1 右；两段各 `62 × 44`，较改前 `88px` 明显加宽并向左挤 |
| 新建按钮（New） | `x=16, y=196, 175 × 44, right=191` | **`x=16, y=196, 152 × 44, right=168`** | 左列行 2；与排序同 `x=16`、同宽 `152px`（误差 `0.00px`） |
| 上传按钮（Upload） | `x=199, y=196, 175 × 44, right=374` | **`x=176, y=196, 198 × 44, right=374`** | 右列行 2；`筛选 66 + 间距 8 + 布局切换 124 = 198px = 上传宽`（误差 `0.00px`） |
| 横向滚动溢出 | `390 / 390`（无溢出） | **`390 / 390`（无溢出）** | 列间距 `8px`、行间距 `8px`，五控件高度均为 `44px` |

#### 窄屏移动端 `360 × 800`（内容宽 `328px`，coarse pointer）

| 控件 | 改前 (`x, y, w × h, right`) | 改后 (`x, y, w × h, right`) | 说明与断言核对 |
| --- | --- | --- | --- |
| 排序胶囊（Sort） | `x=16, y=144, 180 × 44, right=196` | **`x=16, y=144, 138.97 × 44, right=154.97`** | 左列行 1；方向钮 `40×44` + 下拉 `98.97×44`，「修改时间」`scrollWidth=56 <= clientWidth=56`（不截断） |
| 筛选胶囊（Filter） | `x=204, y=144, 44 × 44, right=248` | **`x=162.97, y=144, 60.11 × 44, right=223.08`** | 右列行 1 左；全胶囊纯图标居中 |
| 布局切换（View Toggle） | `x=256, y=144, 88 × 44, right=344` | **`x=231.08, y=144, 112.92 × 44, right=344`** | 右列行 1 右；两段各 `56.45 / 56.47 × 44` |
| 新建按钮（New） | `x=16, y=196, 160 × 44, right=176` | **`x=16, y=196, 138.97 × 44, right=154.97`** | 左列行 2；与排序同宽 `138.97px`（误差 `0.00px`） |
| 上传按钮（Upload） | `x=184, y=196, 160 × 44, right=344` | **`x=162.97, y=196, 181.03 × 44, right=344`** | 右列行 2；`60.11 + 8 + 112.92 = 181.03px = 上传宽`（误差 `0.00px`） |
| 横向滚动溢出 | `360 / 360`（无溢出） | **`360 / 360`（无溢出）** | 列间距 `8px`、行间距 `8px`，五控件高度均为 `44px` |

#### 桌面端 `1280 × 900`（fine pointer，零回归）

| 控件 | 改前 (`x, y, w × h`) | 改后 (`x, y, w × h`) |
| --- | --- | --- |
| 排序 / 筛选 / 布局切换 / 新建 / 上传 | `160×32` / `32×32` / `146×32` / `74×32` / `74×32`（同顶边 `y=88`） | **`160×32` / `32×32` / `146×32` / `74×32` / `74×32`（同顶边 `y=88`，完全不变）** |

---

### 3. 其他路由工具栏实测（挂载页 / 回收站 / 最近 / 收藏）

- **挂载页 `/mount/archive`**：
  - `@390`：行 1 `布局切换` 占满右列宽 **`x=176, y=144, 198 × 44, right=374`**（两段各 `99 × 44`）；行 2 `新建` **`x=16, y=196, 152 × 44`**、`上传` **`x=176, y=196, 198 × 44, right=374`**（布局切换与上传同左缘、同右缘、同宽 `198px`）。
  - `@360`：行 1 `布局切换` **`x=162.97, 181.03 × 44`**；行 2 `新建` **`x=16, 138.97 × 44`**、`上传` **`x=162.97, 181.03 × 44`**，无溢出。
- **回收站 `/trash`**：
  - `@390` 未选中：行 1 `布局切换` 居右列 **`x=176, y=144, 198 × 44, right=374`**；行 2 `清空` 占满整行宽 **`x=16, y=196, 358 × 44, right=374`**。
  - `@390` 已选中文件：行 1 `布局切换` 居右列 **`x=176, y=144, 198 × 44`**；行 2 `永久删除` **`x=16, y=196, 175 × 44`** + `8px` + `清空` **`x=199, y=196, 175 × 44, right=374`**（整行 `358px` 均分，不破版）。
  - `@360` 已选中文件：行 1 `布局切换` **`x=162.97, 181.03 × 44`**；行 2 `永久删除` **`160 × 44`** + `8px` + `清空` **`160 × 44`**（整行 `328px`），无溢出。
- **最近 `/recent` 与收藏 `/favorites`（`@390`）**：
  - 单行高度 `44px`（`#leading` 与 `extra` 空插槽自动隐藏，无多余空行），`布局切换` 居右列 **`x=176, y=144, 198 × 44, right=374`**。

---

## 四、测试与构建结果

- **前端全量单元测试**：`node --import tsx --test app/utils/*.test.ts` → **201 passed, 0 failed**（共 45 个测试套件，含更新后的 `files-toolbar.test.ts` 与 `menu-items.test.ts`）。
- **生产构建**：`pnpm build` → **构建成功**（`dist/public` + `dist/server` 无错误）。
- **全量仓库测试**：`pnpm test`（共 701 项测试）：
  - 前端测试全部通过；后端测试中 `server/utils/dav-acceptance.test.ts` 在宿主时钟回跳时偶发抖动，独立复跑 `node --import tsx --test server/utils/dav-acceptance.test.ts` → **19 passed, 0 failed**。
  - 唯一稳定失败项为基线 `origin/main`（`6564683`）既有的后端同步测试 `server/utils/sync-p3.test.ts:1918`（`retains excluded snapshots and targets when narrowing and resumes incremental sync when widening`）。本次改动未触及任何 `server/` 代码（`git diff origin/main -- server/` 为空）。

---

## 五、改前 / 改后截图路径

深色模式（`zh-CN`）对比截图已保存至 `shots-menu-toolbar/{before,after}/` 并随分支提交：

- 齿轮菜单 `390 × 844`：`shots-menu-toolbar/{before,after}/profile-menu-390.png`
- 首页工具栏 `390 × 844`：`shots-menu-toolbar/{before,after}/home-toolbar-390.png`
- 首页工具栏 `360 × 800`：`shots-menu-toolbar/{before,after}/home-toolbar-360.png`
- 补充核对截图（挂载页 390、回收站 390、桌面 1280 齿轮菜单与排序下拉）：
  - `shots-menu-toolbar/{before,after}/mount-toolbar-390.png`
  - `shots-menu-toolbar/{before,after}/trash-selected-390.png`
  - `shots-menu-toolbar/{before,after}/profile-menu-1280.png`
  - `shots-menu-toolbar/{before,after}/sort-menu-1280.png`

---

## 六、分支与提交信息

- 分支：`task/menu-toolbar-spacing`（基于 `origin/main` `6564683`）
- 实现与截图提交：`8d51066`（报告随后续提交一并推送至 `origin/task/menu-toolbar-spacing`，未合并 `main`，未执行部署）
