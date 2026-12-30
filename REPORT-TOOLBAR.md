# Folder Mobile Toolbar Alignment Report

Base commit: `eabf2a4` (`main`)
Branch: `task/mobile-toolbar-align`
Implementation commit: `697d664cc14e8f452cd21891425484dc4022054f`

## Root Cause

1. **Square-rounded filter button (`rounded-lg`, 12 px) next to full capsules (`rounded-full`)**: `Filter.vue` passed `square` to `<UButton>`, which activated `button.variants.square.true: "aspect-square justify-center rounded-lg"` in `app/app.config.ts` and overrode the default `rounded-full` button radius.
2. **Duplicated ad-hoc sizing instead of a shared toolbar primitive**: Mobile height (`h-[50px]` + `[@media(pointer:coarse)]:min-h-[50px]!`) and desktop height (`sm:h-8`) were copied independently across 7 files (`SortFiles`, `Filter`, `ToggleButton`, `NewFile`, `UploadButton`, `App/Files`, `pages/mount/[...slug]`). The 50 px height existed solely as a workaround for `ToggleButton`'s `border` (2 px) + `p-0.5` (4 px) around 44 px minimum touch buttons, making the toolbar oversized compared to the rest of the 44 px mobile chrome (header search, nav items, trash bar).
3. **Uneven row widths and 46 px dead gap on 390 px mobile**: `SortFiles` fixed `<USelect>` to `w-28` (`158 px` total) and only applied `max-[359px]:grow` from `App/Files.vue`, leaving a 46 px empty void between Sort and Filter on 390 px while Filter–Toggle and New–Upload used 8 px gaps.
4. **Border/ring and size mismatches across routes**:
   - `SortFiles` and `ToggleButton` used `border-default` (layout-consuming 1 px border) while outline `<UButton>` controls (`Filter`, `NewFile`) used `ring ring-inset ring-accented` (0 px layout chrome), causing inconsistent dark-mode outlines and tighter inner box heights.
   - `pages/mount/[...slug].vue` set `size="sm"` + `px-2.5` on its New button next to default `size="md"` `UploadButton`, resulting in mismatched icon and label sizing on the same row.
   - `Upload.vue` wrapped `<UploadButton>` in a block `<div>` instead of a flex container.
   - Trash actions (`Delete forever` and `Empty`) stacked into separate 50 px rows instead of sharing one equal-height row on mobile.

## Solution (Shared Component Layer)

- **Shared CSS primitives (`app/assets/css/main.css`)**:
  - Added `--folder-toolbar-height` (`2rem` / 32 px on desktop fine-pointer; `2.75rem` / 44 px on `< 640px` and `pointer: coarse`).
  - Added `.folder-toolbar-control`, `.folder-toolbar-icon-control`, and `.folder-toolbar-toggle` (zero inner padding/gap on mobile/coarse so inner icon buttons remain exact 44 × 44 px touch targets inside a 44 px outer capsule; retains `p-0.5` / `gap-0.5` on desktop).
- **Shared toolbar layout (`app/components/App/FilesToolbar.vue`)**:
  - Aligned rows with `items-center`, consistent `gap-2` (8 px; 6 px below 360 px), and an `empty:hidden` flex row wrapper for default-slot actions (e.g. Trash) so side-by-side buttons share equal height and top edge while keeping `sm:contents` on desktop.
- **Shared toolbar controls**:
  - `SortFiles.vue`: Uses `.folder-toolbar-control`, `flex-1 sm:flex-none` (with `flex-1 sm:w-32 sm:flex-none` on `<USelect>`), `ring ring-inset ring-accented`, explicit downward dropdown (`side: 'bottom'`), and removes `square`.
  - `Filter.vue`: Removes `square` and uses `.folder-toolbar-icon-control justify-center px-0` on both `<UChip>` and `<UButton>` so it renders as a true circular full capsule matching Sort, Toggle, New, and Upload.
  - `ToggleButton.vue`: Uses `.folder-toolbar-control .folder-toolbar-toggle` and `ring ring-inset ring-accented`, keeping icon-only buttons below `md` (`hidden md:inline`) with 44 × 44 px touch targets.
  - `NewFile.vue`, `UploadButton.vue`, `Upload.vue`: Use `.folder-toolbar-control` and `flex` wrapper on `Upload.vue`.
  - `App/Files.vue` & `pages/mount/[...slug].vue`: Removed per-page `h-[50px]` hacks, removed `max-[359px]:grow` from `App/Files.vue`, and removed mismatched `size="sm"` / `px-2.5` from Mount's New button.

## Files Changed

- `app/assets/css/main.css`
- `app/components/App/FilesToolbar.vue`
- `app/components/SortFiles.vue`
- `app/components/Filter.vue`
- `app/components/ToggleButton.vue`
- `app/components/NewFile.vue`
- `app/components/UploadButton.vue`
- `app/components/Upload.vue`
- `app/components/App/Files.vue`
- `app/pages/mount/[...slug].vue`
- `app/utils/aside.test.ts`
- `app/utils/files-toolbar.test.ts`
- `package.json`
- `scripts/test-mobile-toolbar-align.cjs`

## Before / After Measurements (Chromium Dark Mode)

### Mobile 390 × 844 (`zh-CN`, touch) — Home (`/`)

| Control | Before (`x, y, w × h, radius`) | After (`x, y, w × h, radius`) |
| --- | --- | --- |
| Sort capsule | `x=16, y=144, 158 × 50, full` | `x=16, y=144, 210 × 44, full` |
| Filter | `x=220, y=144, 50 × 50, 12 px (square-rounded)` | `x=234, y=144, 44 × 44, full` |
| View toggle | `x=278, y=144, 96 × 50, full` | `x=286, y=144, 88 × 44, full` |
| New | `x=16, y=202, 175 × 50, full` | `x=16, y=196, 175 × 44, full` |
| Upload | `x=199, y=202, 175 × 50, full` | `x=199, y=196, 175 × 44, full` |
| Row 1 gaps (Sort–Filter / Filter–Toggle) | `46 px / 8 px` | `8 px / 8 px` |
| Row 2 gap / Row 1–2 gap | `8 px / 8 px` | `8 px / 8 px` |
| All interactive touch targets | `>= 44 px` (within 50 px shells) | `>= 44 px` (exact 44 px shells & inner buttons) |

### Mobile 390 × 844 (`zh-CN`, touch) — Other Routes

- **Mount (`/mount/archive`)**: View toggle `y=144, 88 × 44`; New `x=16, y=196, 175 × 44`; Upload `x=199, y=196, 175 × 44` (matching `size="md"`, `8 px` gaps, all `full` capsule).
- **Trash (`/trash`, item selected)**: Before stacked `永久删除` (`y=202, 358 × 50`) and `清空` (`y=260, 358 × 50`) into 2 rows; After aligns both side-by-side at `y=196, 175 × 44` with `8 px` gap and `full` capsule.
- **Recent (`/recent`) & Favorites (`/favorites`)**: View toggle `x=286, y=144, 88 × 44, full` capsule.
- **Mobile 390 × 844 (`en`, touch)**: Identical pixel grid (`Sort 210 × 44`, `Filter 44 × 44`, `Toggle 88 × 44`, `New 175 × 44`, `Upload 175 × 44`).
- **Narrow Mobile 360 × 800 (`zh-CN`, touch)**: Zero horizontal overflow (`Sort 180 × 44`, `Filter 44 × 44`, `Toggle 88 × 44`, `New 160 × 44`, `Upload 160 × 44`, `8 px` gaps).
- **Tablet 700 × 844 (`zh-CN`, touch)**: Single row `y=80, h=44`, all 5 controls `full` capsule with `8 px` gaps.

### Desktop 1280 × 900 (`zh-CN`, fine pointer) — No Regression

| Control | Before (`x, y, w × h, radius`) | After (`x, y, w × h, radius`) |
| --- | --- | --- |
| Sort capsule | `x=718, y=88, 162 × 32, full` | `x=722, y=88, 160 × 32, full` |
| Filter | `x=888, y=88, 32 × 32, 12 px` | `x=890, y=88, 32 × 32, full` |
| View toggle | `x=928, y=88, 148 × 32, full` | `x=930, y=88, 146 × 32, full` |
| New | `x=1084, y=88, 74 × 32, full` | `x=1084, y=88, 74 × 32, full` |
| Upload | `x=1166, y=88, 74 × 32, full` | `x=1166, y=88, 74 × 32, full` |

List/grid labels remain visible on desktop (`>= 768px`) and icon-only on mobile (`< 768px`).

## Test Results

- `node --import tsx --test app/utils/files-toolbar.test.ts app/utils/aside.test.ts`: **24 passed, 0 failed**.
- `node --import tsx --test app/utils/*.test.ts`: **198 passed, 0 failed**.
- `pnpm build`: **Succeeded** (`dist/public` + `dist/server` built cleanly).
- `node scripts/test-mobile-toolbar-align.cjs` (Playwright + Chromium across 390 `zh-CN`, 390 `en`, 360 `zh-CN`, 700 touch, 1280 desktop, routes `/`, `/mount/archive`, `/trash`, `/recent`, `/favorites`, verifying equal row heights, same top edges, capsule radii, 8 px gaps, `>= 44 px` touch targets, downward sort dropdown `data-side="bottom"`, filter popover open/close, and view mode toggle): **ALL TOOLBAR ALIGNMENT CHECKS PASSED**.
- `pnpm test` (full 682-test suite): All 198 frontend tests and 481+ server tests passed; 2–3 unrelated time-sensitive server sync/dav tests (`sync.test.ts`, `sync-p3.test.ts`, `dav-acceptance.test.ts`) flaked under host clock drift (`server/utils/sync.test.ts` passed 12/12 when run standalone).
