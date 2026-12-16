# File index: KV to System R2

Branch `task/r2-index`. The file index now lives in one System R2 object, `.folder/index.json` (binding `BLOB`). Config-class data stays in KV. There is no dual-write and no lazy first-boot import.

WIP `6dc2d44` already moved the repository, favorites, search, maintenance API, and settings UI. This finish-up wired the new tests into `pnpm test`, completed the migration script's environment and Cloudflare API path, fixed strict indexed-access types on the R2 write path, merged `origin/main` (`878a901`), and verified the settings UI on an isolated local server.

## Shape

One document, not shards:

```ts
{ version: 1, updatedAt: number, records: FileRecord[], favorites: Record<userId, string[]> }
```

About 471 records today. Every mutation rewrites that one object through `putJson` / `mutateJson` in `server/sync/r2-bucket.ts`: create with `etagDoesNotMatch: "*"`, update with `etagMatches`, then re-read and reapply up to `ETAG_RETRY_LIMIT` (5) and fail with 409. Each isolate keeps a `WeakMap` cache on the bucket for `FILE_INDEX_TTL_MS` (5 seconds). A write in the same isolate drops the cache. Another isolate can serve a stale read for at most 5 seconds, then it fetches R2 again.

That is the right shape at this size. One conditional rewrite per mutation is simpler than a shard manifest, and the cache keeps list and search off R2. Revisit sharding if the JSON grows into multi-megabytes. The key does not collide with `.folder/sync`, `.folder/events`, `.folder/outbox`, `.folder/write-log`, `.folder/autoclean`, or `.folder/archive`.

`.folder` stays hidden from lists, search, favorites, recent, trash, the sync source picker, retention, trash purge, and DAV reserved-root checks (`isHiddenUserPath` / `isStateEntry` / `rejectReserved`).

Favorites moved into this document. Purge strips them there when `BLOB` exists. The mount directory list cache moved from KV `cache:list:` to an in-memory map (`LIST_CACHE_TTL_MS` 60s, 128 entries). That cache is not the file index and not config.

## When BLOB is missing

`getBlobBinding()` requires `globalThis.__env__.BLOB` with `get`, `put`, and `list`. Production Workers have that binding. Tests install `MemoryFolderBucket` the same way. If the binding is absent, `fileRepository` and favorites fall back to `legacyFileRepository` / KV list keys, and file events stay on their KV keys. That path is for tests and local hub storage only. A production Worker with `BLOB` does not write those index keys.

## KV key audit

`isLegacyIndexKey` is `/^(file:|idx:(?:path:|children:|trash:|favorites:)|idx:user:.+:(?:files|root)$)/`. The migration script copies only those keys. It never writes or deletes KV.

| Key | When BLOB exists | Why |
| --- | --- | --- |
| `file:*` | Not written. Legacy module only. | Record body of the index. Now `records[]`. |
| `idx:path:*` | Not written. | Path lookup is an in-memory scan of `records`. |
| `idx:children:*` | Not written. | Child listing is an in-memory scan. |
| `idx:user:*:files`, `idx:user:*:root` | Not written. | User file and root lists come from `records`. `idx:user:*:bucket` does not match and stays. |
| `idx:trash:*` | Not written. | Trash is `deletedAt` on the record. |
| `idx:favorites:*` | Not written. | Favorites live in the index document. |
| `user:*`, `idx:dav:user:*` | Stays KV | Accounts and DAV login. Config. |
| `settings:dav-username` | Stays KV | DAV display name. Config. |
| `bucket:*`, `idx:bucket:name:*`, `idx:user:*:bucket` | Stays KV | Which logical bucket exists. Config, not file rows. |
| `storage:*`, `idx:storage:mount:*`, `idx:storage:list` | Stays KV | Remote storage connections. Config. |
| `settings:sync-defaults`, `settings:backup-defaults` | Stays KV | Sync defaults. Legacy backup key is read-only. |
| `settings:autoclean` | Stays KV | Autoclean settings. Run state is `.folder/autoclean/state.json`. |
| `sync:scheduler` | Stays KV | Scheduler cursor. Config. |
| `settings:retention-rules` | Stays KV | Rule definitions. Applying a rule writes the file index through `fileRepository`. |
| `idx:owner` | Stays KV | Owner pointer. Config. |
| `idx:auth:fail:*` | Stays KV | Sign-in rate limit. Not an index key. |
| `event:*`, `idx:events:*` | R2 when BLOB exists, else KV | File-event log, not the file index. |
| `cache:list:` | Removed | Mount list cache is in memory. |

KV index writes that remain in the tree are inside `server/repositories/file-kv.ts` and the no-BLOB branches of `server/repositories/favorite.ts`, `server/utils/db.ts` (`purgeTrashed`), and `server/utils/retention.ts` (`keys.userFiles` / `keys.children` reads). Callers go through `fileRepository`, which takes the R2 path whenever `BLOB` is present.

## Write-path checklist

All of these mutate the index only through `fileRepository` or `favoriteRepository`, which call `changeFileIndex` / `putIndexRecord` when `BLOB` exists:

| Path | R2 index |
| --- | --- |
| Upload (`insertUpdateFile`) | create / update |
| API create, rename, move, copy, delete | create / update / trash |
| WebDAV PUT, MOVE, COPY, DELETE, MKCOL | same repository |
| Trash, restore, purge, autoclean purge | `markTrashed` / `purgeMany`; purge also strips favorites in the document |
| Retention move to trash | `fileRepository`; rule document stays KV |
| Favorites add / remove | document `favorites` map |
| Folder measure, consistency check | read the index; consistency uses `nativeBodyKey` |
| Sync source listing | `fileRepository.listChildren` / `listByUser`, skipping `.folder` |
| Sync copy / mirror | drivers move bodies; primary listing uses the index. The engine does not write KV file keys. |
| Rebuild / incremental update | `reconcileFileIndex` → `putJson` on `.folder/index.json` only |

`markTrashed` fails the whole batch on a mismatched record (409) instead of committing a partial trash. `update` merges fields that changed under it during the ETag retry. `putIndexRecord` replaces a `recoveredFromBody` duplicate of the same path and remaps favorites onto the new id.

## Cache, search, maintenance

- Cache: isolate `WeakMap`, 5s TTL, invalidated on a local commit. Returned records are cloned.
- Search debounce: `Search.vue` uses `refDebounced(searchTerm, 300)`. The request fires after the term has been still for 300ms.
- Search cap: `searchFiles` defaults to 50 and clamps to 100. `GET /api/files/search` forwards an optional `limit`. The UI does not send one, so the default applies. Hidden paths are dropped with `isHiddenUserPath`. No KV index read on this path when `BLOB` exists.
- Status: `GET /api/settings/file-index` (auth via `verifyBucket`, `no-store`) returns `{ count, bytes, updatedAt, path }`. `count` is `records.length`.
- Update and rebuild: `POST /api/settings/file-index` with `{ mode: "update" | "rebuild" }`. Rebuild also requires `confirmed: true`. The handler streams `application/x-ndjson` (`queued`, `progress`, `result`, `error`) under `withFileMutationLock`. Listing pages are 500 keys. Prefixes are `{bucket}/` and `.trash/{bucket}/`. `.folder` and unsafe keys are skipped. Bodies are not deleted. `.folder/sync` and the other state objects are not written.
- Update is not destructive, so the UI does not confirm it. A missing body is flagged `bodyMissing` and counted as missing. Size and etag are repaired from the body. New bodies are added with `recoveredFromBody: true` and a new id. Folder records, favorites, `trashReason`, timestamps, dimensions, and other metadata on a surviving record are kept. Empty folders are kept.
- Rebuild uses the same scan. The first time a body is missing, the record is flagged and kept. A later rebuild drops records that are still flagged `bodyMissing`. The in-app confirm dialog says that. It is `useConfirm` / `ConfirmDialog` (`data-confirm-cancel`, `data-confirm-ok`), not `window.confirm`.
- A concurrent upload during reconcile is protected: the retry loop compares the record with the pre-scan snapshot and skips ids and body keys that changed, then writes with the current ETag.

Settings UI is `IndexSettings.vue` on the general tab, inside a native `<details>`. Copy is in `i18n/locales/en.json` and `zh-CN.json`.

## Migration script

```
node scripts/migrate-kv-index-to-r2.mjs --backup <new-file> [--dry-run | --force]
```

`--backup` is required. `--dry-run` and `--force` cannot be combined. The script prints the account, namespace id, title, title-or-id source, bucket, which env supplied the bucket, binding name `BLOB`, object key, and transport. It does not print the token.

| Env | Role |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` or `CF_ACCOUNT_ID` | Account. |
| `CLOUDFLARE_API_TOKEN` or `CF_API_TOKEN` | KV list/get and, without S3 keys, the R2 write. |
| `CLOUDFLARE_KV_NAMESPACE_ID` | Use this namespace. |
| `CLOUDFLARE_KV_NAMESPACE_TITLE` | Title lookup when the id is unset. Default `folder-kv`. |
| `CLOUDFLARE_R2_BUCKET_NAME` or `R2_BUCKET_NAME` or `R2_BUCKET` | Bucket. Default `folder`. Wrangler example files use a placeholder; the brief's prod bucket is `folder`. |
| `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` | Both set: S3 conditional PUT (`If-Match` or `If-None-Match: *`). Otherwise Cloudflare API GET-then-PUT. |

The backup is written with `wx` and mode `0600` before mapping: `{ version: 1, exportedAt, entries }`. KV access is GET only (list plus batched value reads). The script maps `file:` rows, fills user, bucket, parent, and path from the idx lists, skips `.folder` rows, and writes `.folder/index.json`.

Idempotence: if the object exists and `--force` is absent, it checks `verifyIndex` (records and favorites only; `updatedAt` changes every run and is ignored). A write this process just performed is read back, including `updatedAt`, and then verified. Sample ids are the first, middle, and last record.

The API transport has a small GET-then-PUT race. The S3 transport is conditional. Do not run this script in this session; the coordinator runs it against production before deploy.

Lazy first-boot import is not implemented. A Worker that starts with no index object shows an empty drive until the script writes it (confirmed locally: "Index has not been written", 0 records). After the script, later Worker writes create and update that object. Running the script with `--force` after users have written would replace the live index and drop rows added since cutover. Bodies would remain. Do not pass `--force` after traffic.

## Tests

`pnpm test` is `node --import tsx --test --test-concurrency=1` plus the listed files. `server/utils/file-index.test.ts` is now on that list (12 tests): R2 CRUD with no KV index writes, ETag conflict merge, cache reuse / clone / TTL, search cap and `.folder` hidden, rebuild metadata and paging, incremental flag then rebuild removal, concurrent upload retry, recovered-id remap, migration mapping, migration env defaults, and a source check that `readKvIndex` only uses GET.

`~~` aliases come from `.nuxt/tsconfig.json`, which is gitignored. The first full run in this worktree was before `nuxt prepare`: 261 tests, 257 pass, 4 fail, all `Cannot find package '~~'`. After `pnpm exec nuxt prepare`, before merging main: 328 pass, 0 fail. That is the pre-merge suite on this branch, including the 12 new tests, so the older suite on the merge base is 316. `origin/main` (`878a901`) was not executed by itself. It adds 6 click-selection tests, so its expected count is 322. After the clean merge and again after the type fixes: **334 pass, 0 fail**.

`pnpm exec nuxi typecheck` cannot run here: `vue-tsc` is not installed, and it was not added (that would change the lockfile). `tsc --noEmit -p server/tsconfig.json` reports the existing Nuxt auto-import noise, including `node:test` resolution on every test file. The indexed-access errors in `favorite.ts`, `file.ts`, and `index-maintenance.ts` were fixed. Remaining `file-index.test.ts` diagnostics are the shared `node:test` ones.

## Screenshots

Isolated `nuxi dev` on `127.0.0.1:3456` with a throwaway admin password, `NUXT_BUCKET_NAME=box`, and Cloudflare tokens unset. Local hub under `.data/` (gitignored). No production KV, R2, or D1.

- `shots-r2-index/settings-collapsed-1280.png` — General, folded "File index".
- `shots-r2-index/settings-expanded-1280.png` — 0 records, 0 B, "Index has not been written", `System R2 .folder/index.json`, Update and Rebuild.
- `shots-r2-index/settings-confirm-1280.png` — in-app "Rebuild index" dialog, Cancel and red Rebuild index.
- `shots-r2-index/settings-result-1280.png` — after Update on the empty local bucket: 0 records, 67 B, timestamp set, `Scanned 0 · Added 0 · Removed 0 · Updated 0 · Kept 0 · Missing bodies 0 · 0.03s`.

## Risks and rollback

- Cut over by running the script, then deploying this Worker. The other order leaves an empty drive until the object exists, or, with `--force` after traffic, drops post-cutover index rows.
- No dual-write. KV index keys are left in place and become stale at cutover. Rollback is reverting the Worker commit. Restoring service from KV brings back the pre-migration index and loses mutations made after cutover. Deleting the KV namespace or the old keys is out of scope.
- The API migration write is not conditional. Prefer the S3 key pair when a concurrent writer is possible. Still run the script before the new Worker is serving.
- Cross-isolate reads can be 5 seconds stale. Same-isolate writes see their own commit.
- Rebuild drops a record only after a previous scan already flagged `bodyMissing`. An interrupted move can look missing once; the second rebuild is what removes it. File bodies stay.
- `nuxi typecheck` was not run because `vue-tsc` is absent. The node test suite is the verification that ran.

Do not merge this branch to `main` from here, and do not deploy.
