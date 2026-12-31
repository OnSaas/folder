# Folder 下拉菜单收紧 + 顶栏齿轮图标报告

- 基线提交：`cef5885`（`origin/main`）
- 分支：`task/dropdown-compact`（未合并 `main`，未部署）
- 实现提交：`f26e238`
- 截图模式：深色模式（`dark`），`zh-CN`，桌面 `1280 × 900`（fine pointer）与移动 `390 × 844`（coarse pointer / touch）

## 一、根因分析（留白来自哪几层样式）

1. **Nuxt UI 默认主题层（`.nuxt/ui/{select,dropdown-menu,context-menu}.ts`）**
   - `select.slots.content` 默认包含 `w-(--reka-select-trigger-width)`：排序下拉（`SortFiles.vue`）在移动端 `flex-1` 撑满触发器宽度 `166px`、桌面端 `sm:w-32` 为 `128px`，导致下拉面板被强制拉宽到 `166px` / `128px`，远宽于「修改时间 + ✓」的内容宽度（约 `104px`）。
   - `dropdownMenu.slots.content` 与 `contextMenu.slots.content` 默认包含 `min-w-32`（`128px`），较短菜单和子菜单被迫保留多余留白。
   - 默认 `size="md"` 的 `itemLeadingIcon` / `itemTrailingIcon` 为 `size-5`（`20px`），且 `itemTrailing` 占位 `<span>` 始终渲染，无右侧对号/箭头/快捷键的条目仍被 flex `gap` 撑出尾部空白。
2. **共享组件与页面硬编码固定宽度**
   - `AppContextMenu.vue` 在内容容器硬编码了 `w-64`（`256px`），且通过递归 `<AppContextMenuContent sub :class="props.class">` 传给所有子菜单，导致文件三点菜单、右键菜单以及所有子菜单统统被锁死 `256px`。
   - `FileMenu.vue` 额外传入了 `size="xl"`（桌面行高 `40px+`、图标 `24px`），与 `FileMoreMenu.vue` 视觉密度不一致。
   - `ProfileMenu.vue` 硬编码 `:ui="{ content: 'w-52' }"`（`208px`），主菜单和「语言 / 主题」子菜单全部被拉宽到 `208px`（超过一半空白）。
   - `NewFile.vue` 硬编码 `:ui="{ content: 'w-48' }"`（`192px`），移动端隐藏快捷键后大片留白。
   - `AppContextMenuContent.vue` 快捷图标行桌面端固定 `min-h-10`（`40px`）与 `size-5` 图标。
   - `Filter.vue`（基于 `AppPopover`）内层使用 `gap-4 p-4`（`16px` 内边距与 `16px` 间距），留白偏松。
   - `WebhookSettings.vue` 与 `TelegramSettings.vue` 直接使用 `<UDropdownMenu>`，未统一走 `<AppDropdownMenu>` 共享封装。
3. **全局粗指针/移动端触控样式层（`app/assets/css/main.css`）**
   - `@media (width < 640px), (pointer: coarse)` 中把 `[role="menuitem"]`、`[role="menuitemcheckbox"]`、`[role="menuitemradio"]`、`[role="option"]` 与工具栏按钮一并设为 `min-height: 2.75rem`（`44px`），导致菜单行偏高；收紧到 `2.5rem`（`40px`）并将菜单角色排除出 `button` 的 `2.75rem` 选择器，既保持所有菜单项（含子菜单 `<button role="menuitem">`）统一的 `40px` 触控高度（满足 `40-44px`），又不影响工具栏按钮 `44px` 规格。

## 二、改动说明

### 问题一：共享层统一收紧下拉菜单与弹出面板
- **`app/app.config.ts`**：在 `select`、`dropdownMenu`、`contextMenu` 共享主题覆写中统一：
  - `content` 改为 `w-max min-w-0`（`select` 保留 `folder-select-panel` 的最大宽高约束），彻底移除 `w-(--reka-select-trigger-width)` 与 `min-w-32`。
  - `group` 保持 `p-1 isolate`（面板上下左右外边距 `4px`）。
  - `itemTrailing` 增加 `empty:hidden`，保留右对齐 `ms-auto` 同时消除无尾标条目的幽灵空白。
  - `variants.size.md` 收紧为 `item: "px-2 py-1.5 text-sm gap-2"`（桌面精确行高 `32px`），`itemLeadingIcon` / `itemTrailingIcon` 统一 `size-4`（`16px`）；`size.sm` 同步收紧。
- **`app/assets/css/main.css`**：在 `@media (width < 640px), (pointer: coarse)` 中拆分菜单项为 `min-width: 2.5rem; min-height: 2.5rem`（`40px`），并将菜单角色从 `button` 的 `2.75rem` 规则排除，保持桌面/移动留白比例一致、粗指针仅放大行高。
- **`app/components/AppContextMenu.vue` & `AppContextMenuContent.vue` & `FileMenu.vue`**：移除硬编码 `w-64` 与 `size="xl"`；快捷操作按钮桌面收紧为 `min-h-8 min-w-8` + `size-4` 图标（移动端/粗指针由 `[role="menuitem"]` 自动撑到 `40 × 40px`）。
- **`app/components/ProfileMenu.vue` & `NewFile.vue`**：移除硬编码 `w-52` 与 `w-48`，按内容自适应宽度。
- **`app/components/Filter.vue`**：筛选弹窗内层从 `gap-4 p-4` 收紧为 `gap-2.5 p-3`（`12px` 内边距、`10px` 间距）。
- **`app/components/WebhookSettings.vue` & `TelegramSettings.vue`**：改为使用共享 `<AppDropdownMenu>`。

### 问题二：顶栏人形图标换齿轮 + 菜单图标核对
- **顶栏入口图标**：`app/components/ProfileMenu.vue` 按钮图标从 `lucide:user` 更换为齿轮 `lucide:settings`。
- **菜单内图标（不改文案、功能与顺序）**：
  - 「设置」：`i-lucide-settings` → `i-lucide-sliders-horizontal`（避免与顶栏齿轮入口重复）。
  - 「语言」：`i-lucide-languages` → `i-lucide-globe`。
  - 「主题」：主条目保留 `i-lucide-sun-moon`，子菜单三项补充贴合图标：`浅色` `i-lucide-sun`、`深色` `i-lucide-moon`、`跟随系统` `i-lucide-monitor`（勾选对号保留靠右）。
  - 「退出」：保留 `i-lucide-log-out`。
- **顶栏单按钮主题切换（`app/components/ColorMode.vue`）语义核对**：
  - `ColorMode.vue` 采用「当前状态」语义：`isDark`（深色模式）显示 `i-lucide-moon` 且 `aria-label` 为 `theme.dark`（「深色」），浅色模式显示 `i-lucide-sun` 且 `aria-label` 为 `theme.light`（「浅色」），图标与无障碍标签语义一致，未改动。
- **组件名说明**：保留 `ProfileMenu.vue` 组件文件名与 `App/Header.vue` 引用不变，避免与并行分支产生无谓重命名冲突。

## 三、改动文件列表

- `app/app.config.ts`
- `app/assets/css/main.css`
- `app/components/AppContextMenu.vue`
- `app/components/AppContextMenuContent.vue`
- `app/components/FileMenu.vue`
- `app/components/Filter.vue`
- `app/components/NewFile.vue`
- `app/components/ProfileMenu.vue`
- `app/components/TelegramSettings.vue`
- `app/components/WebhookSettings.vue`
- `app/utils/menu-items.test.ts`（新增共享紧凑菜单与顶栏齿轮图标回归断言）

## 四、改前 / 改后坐标对比（Chromium 深色模式 `zh-CN`）

### 桌面端 `1280 × 900`（fine pointer）

| 菜单 / 面板 | 改前 宽×高 (px) | 改后 宽×高 (px) | 改前 行高 (px) | 改后 行高 (px) | 上下内边距 (px) | 方向 (`data-side`) |
| --- | --- | --- | --- | --- | --- | --- |
| 排序下拉（触发器 `128 × 32`） | `128 × 103.97` | **`104 × 103.95`** | `32` | **`32`** | `4 / 4` | `bottom` |
| 文件三点菜单（含快捷栏） | `256 × 226` | **`176 × 217.94`** | `32`（快捷 `40`） | **`32`**（快捷 **`32`**） | `4 / 4` | `bottom` |
| 存储管理三点菜单 | `128 × 167.94` | **`118 × 167.92`** | `32` | **`32`** | `4 / 4` | `bottom` |
| 顶栏齿轮菜单（ProfileMenu） | `208 × 145` | **`100 × 144.94`** | `32` | **`32`** | `4 / 4` | `bottom` |
| 主题子菜单（浅色/深色/跟随系统） | `208 × 103.95` | **`104 × 103.95`** | `32` | **`32`** | `4 / 4` | `bottom` |
| 新建下拉菜单（含快捷键） | `192 × 72` | **`175.58 × 71.98`** | `32` | **`32`** | `4 / 4` | `bottom` |
| 筛选弹窗（Filter Popover） | `136 × 163.97` | **`128 × 137.97`** | — | — | `16` → **`12`**（gap `16` → **`10`**） | `bottom` |

### 移动端 `390 × 844`（coarse pointer / touch）

| 菜单 / 面板 | 改前 宽×高 (px) | 改后 宽×高 (px) | 改前 行高 (px) | 改后 行高 (px) | 上下内边距 (px) | 方向 (`data-side`) |
| --- | --- | --- | --- | --- | --- | --- |
| 排序下拉（触发器 `166 × 44`） | `166 × 140` | **`104 × 128`** | `44` | **`40`** | `4 / 4` | `bottom` |
| 文件三点菜单（含快捷栏） | `256 × 290` | **`216 × 266`** | `44`（快捷 `44`） | **`40`**（快捷 **`40`**） | `4 / 4` | `bottom` |
| 存储管理三点菜单 | `128 × 228` | **`118 × 208`** | `44` | **`40`** | `4 / 4` | `bottom` |
| 顶栏齿轮菜单（ProfileMenu） | `208 × 193` | **`100 × 177`** | `44` | **`40`** | `4 / 4` | `bottom` |
| 主题子菜单（浅色/深色/跟随系统） | `208 × 140` | **`104 × 128`** | `44` | **`40`** | `4 / 4` | `bottom` |
| 新建下拉菜单 | `192 × 96` | **`126 × 88`** | `44` | **`40`** | `4 / 4` | `bottom` |
| 筛选弹窗（Filter Popover） | `136 × 188` | **`128 × 162`** | — | — | `16` → **`12`**（gap `16` → **`10`**） | `bottom` |

> 桌面端全部下拉菜单行高稳定在 `32px`（目标 `32–36px`），面板上下内边距 `4px`（目标 `4–6px`）；移动端/粗指针行高统一 `40px`（目标 `40–44px`），面板宽度均紧贴内容，对号靠右、主菜单与子菜单均向下展开。

## 五、测试结果

- **前端全量单元测试**：`node --import tsx --test app/utils/*.test.ts` → **201 passed, 0 failed**（含新增的紧凑菜单与齿轮图标 3 条回归用例）。
- **生产构建**：`pnpm build` → **构建成功**（`dist/public` + `dist/server` 均无报错）。
- **全量仓库测试**：`pnpm test` → **693 passed, 1 failed**（共 694 项）。
  - 唯一失败项：`server/utils/sync-p3.test.ts:1918`（`retains excluded snapshots and targets when narrowing and resumes incremental sync when widening`，`actual: 'failed', expected: 'success'`）。
  - **与纯 `main` 对照说明**：本次改动完全局限于 `app/`（`git diff --stat origin/main -- server/` 为空，未修改任何后端/同步代码），该失败为基线 `origin/main`（`cef5885`）既有的后端同步测试失败，与本次改动无关。

## 六、截图路径

所有改前/改后对比截图均保存在 `/data/workspace/folder-dropdown/shots-dropdown/{before,after}/`（深色模式 `zh-CN`）：

- 排序下拉：`shots-dropdown/{before,after}/sort-desktop-1280.png`、`sort-mobile-390.png`
- 文件三点菜单：`shots-dropdown/{before,after}/file-more-desktop-1280.png`、`file-more-mobile-390.png`
- 存储三点菜单：`shots-dropdown/{before,after}/storage-more-desktop-1280.png`、`storage-more-mobile-390.png`
- 顶栏右上角：`shots-dropdown/{before,after}/header-desktop-1280.png`、`header-mobile-390.png`
- 顶栏齿轮菜单：`shots-dropdown/{before,after}/profile-menu-desktop-1280.png`、`profile-menu-mobile-390.png`
- 主题子菜单：`shots-dropdown/{before,after}/profile-theme-sub-desktop-1280.png`、`profile-theme-sub-mobile-390.png`
- 新建菜单：`shots-dropdown/{before,after}/new-menu-desktop-1280.png`、`new-menu-mobile-390.png`
- 筛选弹窗：`shots-dropdown/{before,after}/filter-desktop-1280.png`、`filter-mobile-390.png`

## 七、推送状态

- 已推送分支 `task/dropdown-compact` 至 `https://github.com/OnSaas/folder.git`（代码与截图提交 `f26e238` 已推送成功，随后附加本报告提交并推送至同一分支）。
- 未合并 `main`，未执行部署。
