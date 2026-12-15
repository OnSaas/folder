# Folder UI 3.0

Base: `eb0965d` (origin/main had not moved when this work started). UI shipped on `main` as merge `0be7f30804978d93eead68d1f5421c9378af9504` (PR #8). Branch `task/folder-ui-3` deleted.

After that merge, other work landed on `main`: `b198e89`, `471050b`, and merge `89abdec21ca55da0b578730d190972a63a52f262`. Those commits change sync, transfers, and WebDAV password handling. They are not part of this UI task. `HEAD` at the time of this note is `89abdec`.

## Commits

- `17d1fd8` feat(ui): apply warm workspace tokens and compact shell (P1)
- `30cd3bb` feat(ui): compact the file browser and batch bar (P2)
- `d797f22` feat(ui): unify sync, transfer, settings, and dialogs (P3)
- `639dae9` chore(ui): trim unused copy and tighten file rows (P4)
- `be0ce06` fix(ui): show file names on grid cards

## Changed files

- `app/app.config.ts`
- `app/assets/css/main.css`
- `app/components/App/Aside.vue`
- `app/components/App/File.vue`
- `app/components/App/Files.vue`
- `app/components/App/Footer.vue`
- `app/components/App/Header.vue`
- `app/components/App/Main.vue`
- `app/components/App/View.vue`
- `app/components/BackupPolicy.vue`
- `app/components/ColorMode.vue`
- `app/components/CopyField.vue`
- `app/components/CrossStorageDialog.vue`
- `app/components/DropFiles.vue` (deleted; unused stub)
- `app/components/File.vue`
- `app/components/FileInfo.vue`
- `app/components/FileSkeleton.vue`
- `app/components/Filter.vue`
- `app/components/Logo.vue`
- `app/components/MakeCopy.vue`
- `app/components/MountFile.vue`
- `app/components/Move.vue`
- `app/components/NewFile.vue`
- `app/components/ProfileMenu.vue`
- `app/components/Publish.vue`
- `app/components/Rename.vue`
- `app/components/Search.vue`
- `app/components/SortFiles.vue`
- `app/components/StorageManager.vue`
- `app/components/SyncManager.vue`
- `app/components/Thumbnail.vue`
- `app/components/ToggleButton.vue`
- `app/components/Upload.vue`
- `app/components/UploadQueue.vue`
- `app/components/Usage.vue`
- `app/components/auth/Card.vue`
- `app/layouts/default.vue`
- `app/layouts/guest.vue`
- `app/pages/mount/[...slug].vue`
- `app/pages/settings.vue`
- `app/pages/transfers.vue`
- `i18n/locales/en.json`
- `i18n/locales/zh-CN.json`

## What stayed

Routes, APIs, storage, auth, and the sync engine are unchanged. Sidebar groups stay Files (Home, Recent, Favorites, Public), external storage only when a mount exists, Sync (Sync tasks, Transfer center), and System (Trash, Settings). Usage stays a meter, not a nav item. Settings sections stay inside the settings page. File actions, drag and drop, preview, trash confirm, and menus still work. No two-way sync control was added. Transfer percent is shown only for an immediate run that has `stats.scanned > 0` (`copied / scanned`); otherwise the bar is indeterminate. Upload queue percent is unchanged because the browser knows the file sizes. The UI commits left WebDAV address copy as it was. The edit dialog masked the password and added show and copy. The list never showed the password, and those commits did not change stored secrets. Later core commits stopped returning the password to the browser. On current `main` the settings field is an empty masked input for a new password, with no show or copy control. Address copy is unchanged.

## Decisions

- Primary buttons use `#C43D10` / `#FF7847` with contrasting text. Accent `#FA5B24` is for borders and focus, not body text or white-on-orange fills. Selected cards use a ring, not inverted text.
- Nuxt UI slot class strings were not replaced, so component theme classes stay intact.
- Home title is Home when the view is the drive root.
- Sync advanced options stay collapsed, and stay open while mirror delete is selected. The mirror warning stays visible outside that block.
- `common.save` is used for save forms. Create flows keep `common.submit`.
- Page titles are Recent and Public. Filter scope label is All files.
- 21 unused translation keys were removed from both locales after a quoted-string search. Keys the server still looks up, including `bucket.exists`, were kept. After the UI commits both locales had 295 keys and no key only on one side. Current `main` has 297 keys on each side, still in parity, after the later core commits.
- English Trash is the short destructive label. Chinese stays 移到回收站.
- File detail stacks under the preview below the `md` breakpoint so a 390px screen does not force a 384px side column.
- Grid card names use `display: contents` alone. Pairing it with `flex` let `flex` win, which clipped the name into the thumbnail.

## Tests

- `pnpm test`: 164 pass, 0 fail, 43 suites. Run again after the card-name fix.
- `pnpm build` succeeded on `639dae9` (Nitro cloudflare-module). The follow-up commit is a class change only. Deploy runs the build again.
- `pnpm exec eslint .` exits 2. ESLint 9.39.5 reports no `eslint.config.(js|mjs|cjs)`. No config was added. This is not a lint pass.
- Pre-existing build warnings left as-is: duplicated imports, circular dependency warnings, and `Scheduled task sync:tick is not defined`.

## Screenshots

Chromium, local dev, outside the repo. Overflow was 0 on every shot. Home cards were equal height (114px at 1440, 122px at 390). The long folder name truncates. The Nuxt dev timing badge is visible because these are dev-server shots.

- `/data/workspace/folder-ui3-brief/shots/home-1440-light.png`
- `/data/workspace/folder-ui3-brief/shots/home-1440-dark.png`
- `/data/workspace/folder-ui3-brief/shots/home-390-light.png`
- `/data/workspace/folder-ui3-brief/shots/home-390-dark.png`
- `/data/workspace/folder-ui3-brief/shots/sync-1440-light.png`
- `/data/workspace/folder-ui3-brief/shots/sync-1440-dark.png`
- `/data/workspace/folder-ui3-brief/shots/sync-390-light.png`
- `/data/workspace/folder-ui3-brief/shots/sync-390-dark.png`
- `/data/workspace/folder-ui3-brief/shots/transfers-1440-light.png`
- `/data/workspace/folder-ui3-brief/shots/transfers-1440-dark.png`
- `/data/workspace/folder-ui3-brief/shots/transfers-390-light.png`
- `/data/workspace/folder-ui3-brief/shots/transfers-390-dark.png`
- `/data/workspace/folder-ui3-brief/shots/settings-1440-light.png`
- `/data/workspace/folder-ui3-brief/shots/settings-1440-dark.png`
- `/data/workspace/folder-ui3-brief/shots/settings-390-light.png`
- `/data/workspace/folder-ui3-brief/shots/settings-390-dark.png`
- `/data/workspace/folder-ui3-brief/shots/login-1440-light.png`
- `/data/workspace/folder-ui3-brief/shots/login-1440-dark.png`
- `/data/workspace/folder-ui3-brief/shots/login-390-light.png`
- `/data/workspace/folder-ui3-brief/shots/login-390-dark.png`

## Deploy and live check

UI merge deploy `49594369990` succeeded: https://github.com/OnSaas/folder/actions/runs/49594369990

The following report commit `a2dc722` started deploy `49594835245`, which was cancelled when `89abdec` was pushed. That concurrency rule keeps only one `main` deploy. Deploy `49595058891` of `89abdec` succeeded: https://github.com/OnSaas/folder/actions/runs/49595058891

Read-only checks against https://box.oonn.me after `49595058891`, using a browser user agent:

- `GET /` 200, title `Folder`
- `GET /settings` 200, title `Folder`
- `GET /sync` 200, title `Folder`
- `GET /transfers` 200, title `Folder`
- `OPTIONS /dav` 200, header `dav: 1`
- `OPTIONS /webdav` 200, header `dav: 1`

The same checks after the UI-only deploy also returned 200 and `dav: 1`, including `GET /auth/signin`. A client with no user agent received 403 from the edge. No production data was written.

## Open issues

- No ESLint config, so lint cannot pass.
- `sync:tick` scheduled-task warning is pre-existing.
- While mirror delete is selected, the advanced details block is forced open.
- Dev screenshots include the Nuxt devtools timing badge. It is not part of the production UI.
- Screenshots show the UI-branch WebDAV password row with show and copy. Current `main` no longer renders those controls.

## Rollback

```
git revert 0be7f30804978d93eead68d1f5421c9378af9504
```

Pushing that revert to `main` runs deploy again. `main` now also contains the later core commits, so a revert of only the UI merge will not by itself remove those.

DONE
