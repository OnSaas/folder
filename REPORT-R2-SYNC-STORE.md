# R2 sync store

Folder sync state now lives in the System R2 bucket (`BLOB`) under the hidden prefix `.folder/`. The Worker no longer binds D1. The production D1 database is untouched; `scripts/migrate-d1-to-r2.mjs` is the copy the coordinator runs.

Branch `task/r2-sync-store`, rebased onto `origin/main` `ee37637` ("Streamline the sync task creation dialog"). The previous baseline was `b60f229`. One commit was replayed. No merge to main. No deploy.

Main's folder scope and automatic cleanup stay. Their D1 reads and writes moved onto this store. The planner, the settings page, and the defaults are unchanged.

## Layout

Shared by the store and the migration script in `server/sync/r2-layout.ts`. An id that is not `^[A-Za-z0-9_-]{1,200}$` is replaced by its SHA-256 in the object key. The id inside the JSON stays as stored.

| Entity | Key |
| --- | --- |
| Job | `.folder/sync/jobs/<id>.json` |
| Run body | `.folder/sync/runs/<id>.json` |
| Stats event | `.folder/sync/runs/<id>/stats/<eventId>.json` |
| Transfer item | `.folder/sync/items/<runId>/<itemId>.json` |
| Snapshot | `.folder/sync/snapshots/<jobId>/<sha256(sourcePath)>.json` |
| Job lock | `.folder/sync/locks/job-<jobId>.json` |
| Archive lock | `.folder/sync/locks/archive.json` |
| File event | `.folder/events/<id>.json` |
| Idempotency pointer | `.folder/events/idem/<sha256(key)>.json` |
| Delivery | `.folder/events/<eventId>/deliveries/<jobId>.json` |
| Outbox | `.folder/outbox/<id>.json` |
| System write | `.folder/write-log/<id>.json` |
| Dead letter | `.folder/sync/dead-letters/<id>.json` |
| Autoclean clock | `.folder/autoclean/state.json` |
| Archive | `.folder/archive/<yyyy-mm>/<path under .folder>` |

The run body stores status, phase, cursor, lease, version, `jobConfiguration`, worker token, lock token, stop request, current path, and the full `errors` array. It does not store the mutable counters. `jobConfiguration` is the same 19-field JSON array the old SQL view produced, captured on the first insert of the run. `source_folders` was a later column and was not in that view, so the snapshot does not include `sourceFolders`. Dead-letter eligibility still compares that 19-field string.

The autoclean clock is `{ lastRunAt }`. It is written only after a real deletion. Settings stay in KV at `settings:autoclean` (`keys.autoclean()`). Trash stays in the file index.

## Source folders

`SyncJob.sourceFolders` is a field on `.folder/sync/jobs/<id>.json`. `saveJob` drops the field when it is missing or empty, so `getJob` returns `undefined` for an old full-disk job and for a job saved with `[]`. A non-empty list is stored as-is. The engine still scans only those folders (`listScopedSourcePage`), and mirror trash skips a snapshot that is outside the scope (`scopedSnapshotFolder`) in addition to the `.folder` state-entry check. `server/sync/source-folders.ts` and the create/edit dialog are the versions from main.

`documentsFromD1` reads `sync_jobs.source_folders` through `sourceFoldersFromRow`. Null, `""`, a non-array, or invalid JSON becomes an absent field and does not throw. A JSON array is kept, including `[]`. The next `saveJob` then drops an empty list, matching the old nullable column.

## Automatic cleanup

`shared/utils/autoclean.ts`, the settings UI, and the defaults are main's. Logs default off, trash defaults off, `logKeepCount` is 1000, `logKeepDays` is 90, `trashDays` is 30. The quiet period is 6 hours. One pass deletes at most 1000 log rows and 50 trash items.

`server/autoclean/directory.ts` no longer opens D1. Settings still go through KV. The clock is the R2 object above. `writeState` keeps the in-memory stamp even when the object write fails, and it never writes the clock to KV. The first write uses `create: !current`, so a missing object is an insert and a later write is an etag update.

Log listing and deletion use the same objects as the sync store. Cleanable run statuses are the strings `success`, `failed`, and `error` (the TypeScript union has no `error`; D1 stored it). `queued` and `running` stay. Deleting a cleanable run also deletes that run's `done` and `skipped` items, live and archived, and `deletePrefix` on its stats. Failed items stay. A dead letter is removed unless its run is `queued` or `running`; a missing run is cleanable. Transfer items are listed only when status is `done` or `skipped` and the run body is gone. File events are cleanable only when status is `processed`; deletion also removes the delivery prefix and the idempotency pointer. Write-log success is `completed` and failed is `conflict`; only `completed` is deleted. Outbox rows are always `active` and are never deleted. Jobs and snapshots are never deleted. A run status of `partial`, `cancelled`, or `blocked` is not cleanable.

Trash list and purge still use the file repository. `nudgeAutoclean` is unchanged: it runs after a successful `finalizeRun` and on `GET /api/transfers`, and a throw inside cleanup does not fail the caller. Autoclean is not on the scheduler tick.

## Archive and cleanup

Archive moves. Autoclean deletes. A finished run's transfer items, a processed event (both `createdAt` and `processedAt` older than 30 days), and an eligible dead letter can match both.

Autoclean lists live keys first, then `.folder/archive/<yyyy-mm>/...`, and keeps the first object per id. A moved copy is still subject to the retention rules. Delete removes the live key and every archive copy. Removing nothing reports the id in `failed` and does not throw, which is the old `changes = 0` result.

`moveLive` treats a disappearing live object as delete winning. It deletes the archive copy it just wrote and returns false. If the live etag or body changed and this call created the archive copy, that copy is deleted and the live object stays. An archive object that already existed with different JSON is left in place, and the live object stays. Neither path throws.

The scheduler tick calls `archiveOldRecords` after `consumeFileEvents`. Main had removed the D1 prune from that tick because autoclean replaced it; the 30-day move still needs the tick. `pruneProcessedFileEvents` calls the same archive function. When both sides match one record, delete wins and the archive copy does not remain.

## Four safeguards

1. **ETag writes.** `putJson` and `mutateJson` in `server/sync/r2-bucket.ts`. A create sends `If-None-Match: *`. An update sends `If-Match` with the etag just read. A null put re-reads, reapplies the mutation, and retries up to `ETAG_RETRY_LIMIT` (5) with a few milliseconds of jitter. Past the cap, `mutateJson` throws `SyncStateConflictError` (409). `saveRun` throws `SyncRunVersionConflictError` (409) when the stored version is not the version the caller holds. State JSON is not written without a condition.

2. **Job lock and run lease.** `R2SyncStore.tryLockJob`, `unlockJob`, and `renewRunLease` in `server/sync/r2.ts`. The lock file is created with `If-None-Match: *` and holds `{ token, until, jobId }`. A second trigger while `until` is in the future returns false, and `withIdleSyncJob` still answers 409 `Wait for the current run to finish`. An expired lock is replaced with `If-Match`, so two takeovers cannot both succeed. `unlockJob` reads the token from the in-memory map shared by every store on this isolate, or from `run.lockToken` when the caller passes `runId`. It conditional-puts `released: true`, re-reads, and deletes only when the etag is still that released write. `tryClaimRun`, `releaseRun`, `renewRunLease`, `withLease`, and `assertWorkerLease` update the run record with the same etag helper. `tryClaimRun` still refuses a live `workerUntil`.

3. **Append-only stats.** `incrementRunStats` writes one new object under the run's `stats/` prefix with `If-None-Match: *` and a fresh id. It does not list existing events first. `getRun`, `listRuns`, and `listRecentRuns` sum the prefix when they build the response. A missing run still returns null. The first `saveRun` of a run whose counters are already non-zero writes one synthetic event (`legacy-<id>`, `synthetic: true`). The migration does the same for historical D1 counters. Later saves do not rewrite those events.

4. **Archive.** `archiveOldRecords` in `server/sync/r2-archive.ts`. The scheduler tick calls it after `consumeFileEvents`. `pruneProcessedFileEvents` calls it too. One lock (`archive.json`, 60s). At most `ARCHIVE_BATCH` (50) objects per tick, items first, then processed events, then dead letters. `ARCHIVE_AGE_MS` is 30 days. A run qualifies when it is not queued or running and `finishedAt ?? startedAt` is older than the cutoff. An event qualifies when it is `processed` and both `createdAt` and `processedAt ?? createdAt` are older than the cutoff. A dead letter qualifies when `replayedAt` is set and old, or when `createdAt` is old and the run is missing or not active. The move writes the archive copy with `If-None-Match: *`, checks the copy, re-reads the live etag, and deletes the live key only when it is unchanged. If the live object vanished or changed after this call created the copy, the copy is deleted and the function returns false. Run bodies, stats events, and idempotency pointers stay live. `listItems` and `getItem` read the archive when the live key is gone. `readStoredEvent` does the same for an archived event body. Autoclean sees those archive copies and deletes them under the retention rules. See "Archive and cleanup".

## D1 method to R2

`SyncStore` is unchanged except `unlockJob(id, now?, runId?)`. The third argument is optional. `MemorySyncStore` ignores it. Callers that already have a run pass `run.id`: `failRun`, `pauseForAuth`, `finalizeRun`, and the checkpoint stop. Unlocks that happen before a run row exists stay two-argument and use the in-memory token. `acceptEventRun` stays on `R2SyncStore` (it was on `D1SyncStore`, not on the interface). Dispatch still detects the class.

| Former D1 method | R2 behavior |
| --- | --- |
| `listJobs` / `getJob` / `saveJob` | JSON under `.folder/sync/jobs/`, etag update |
| `deleteJob` | Deletes the job, its lock, runs, stats, items, snapshots, and matching archive keys |
| `listDueJobs` | Enabled, no `pausedReason`, schedule not manual, `nextRunAt <= now`. Also drops `deletedAt` (see risks) |
| `countEnabledJobs` | `enabled && !deletedAt` (see risks) |
| `tryLockJob` / `unlockJob` / `renewRunLease` | Lock file above. `renewRunLease` is true when this run is still the latest active run and the lock already lasts long enough, even if the timestamp does not move |
| `getRun` / `getActiveRun` / `listRuns` / `listRecentRuns` | Run JSON plus summed stats. Active means queued or running. Recent runs sort active first, then `startedAt` |
| `saveRun` | Version must match on update. Insert is allowed for a new id at any caller version, and the stored version becomes `expected + 1`, matching the old insert. Full `errors` array is kept |
| `incrementRunStats` | Append-only stats event. Returns the new sum, or null when the run is missing |
| `acceptEventRun` | Delivery create with `If-None-Match: *`. The loser deletes the run it just created when the winning delivery names another run |
| `beginImmediateCompletion` / `requestStop` / `setCurrentPath` | Conditional run update. Immediate pause is ignored. Immediate cancel is allowed only in `transfer`. Completion requires immediate + transfer + running + no stop |
| `tryClaimRun` / `releaseRun` / `assertWorkerLease` | Worker token on the run. A leased store refuses writes when the token or expiry does not match |
| `getItem` / `listItems` / `upsertItems` / `updateItem` | Item JSON. Upsert creates when absent, updates `targetPath` and `updatedAt` unless status is `done`, and leaves done rows unchanged. Reads fall back to the archive |
| `getSnapshot` / `listSnapshots` / `saveSnapshot` / `deleteSnapshot` | Snapshot JSON keyed by the source path hash |
| Dead-letter eligibility | `isReplayEligible` in `server/sync/r2-journal.ts`. Same order as the old SQL: run exists, trigger is not immediate, status is queued or running, no stop request, job enabled, no `pausedReason`, stored `jobConfiguration` equals the current job, and the run is the latest for that job (`startedAt` desc, `id` desc). `deletedAt` is not part of that SQL and is not checked |
| File events | `persistFileEvent` writes the idempotency pointer first. A second call with the same key returns the original event. When `BLOB` is absent the old KV path remains, so a Worker without the bucket still records events |
| Deliveries | Create-if-absent. `updateStoredEvent` increments attempts and, on failure, sets `retryAt` to now + 60s. An already processed event is left alone |
| Outbox | Inserted before the KV commit when `BLOB` is present. Commit sets `committed`, then `recordFileEvent`, then delete. Recovery replays committed or visible mutations |
| `system_write_log` | Stages `prepared` → `object_written` → `verified` → `completed` or `conflict`. Recovery selects `object_written` or `verified` with `updatedAt` older than 60s, limit 10. The gate is `getBlobBinding()`, not D1. The journal id is `crypto.randomUUID()` |
| Health | Field names unchanged. `databaseConfigured` means the R2 store is available. With a bucket, `events`, `writes`, `fileOutbox`, and `deadLetters` (newest 25) are filled. `writes.unresolved` counts every stage other than `completed`, including `conflict`. With no bucket those fields are omitted |

`requireSyncStore` and the service helpers return 503 `同步存储未配置，同步引擎不可用`. Dead-letter replay returns 503 `重放需要同步存储`. Replay statuses stay `unavailable` / `missing` / `sent` / `conflict` / `pending`. A changed job still returns 409 `任务配置或运行已变化，需人工处理`.

## `.folder` hiding

Only the root name is reserved. `photos/.folder` is a normal folder.

- Lists, search, favorites, recent, and trash go through the KV index and drop `isHiddenUserPath` (`server/repositories/file.ts`, `server/utils/db.ts`). `getByPath` is not hidden, so internal recovery can still see a row that already exists.
- `server/api/files/consistency.get.ts` drops keys under `.folder/` and hidden bucket paths.
- Usage does not count `.folder`. Those objects are outside the KV index and outside the `{bucket}/` listing prefix, and the consistency listing filters them too.
- folder-measure, retention, purge, and search walk the KV index, so they never see `.folder`.
- Sync scan skips a relative `.folder` or `.trash`, and it skips a target that `isStateEntry` marks as the state directory at the prefix root. Mirror delete and `processItem` refuse those targets. A sync job whose prefix is the reserved root is rejected by `validateStoredJob` before a run starts.
- DAV returns 404 for read methods and 400 `The name .folder is reserved at the system root` for writes, including COPY/MOVE destinations. A nested `.folder` is allowed.
- API create, rename, move, and copy reject the reserved root in `server/utils/db.ts` before a dummy `.folder` segment is popped. The new-file dialog uses `nameIssue(..., { atRoot })` and only flags `.folder` when the dialog is at the system root.

## Deletions

- `server/sync/d1.ts`
- `server/repositories/sync.ts` (`syncJobRepository` and the legacy KV job import)
- `migrations/0001` through `0006`, including `0005_autoclean.sql` and `0006_sync_source_folders.sql`. Production D1 is not dropped. Git history can restore the files.
- `importLegacyJobs`, `importLegacyFileEvents`, and the immediate-transfer KV journal
- The legacy sync executor in `server/utils/sync.ts` (`runLegacySyncJob`, `tickLegacySync`, and the old scan helpers)
- KV key helpers that only served that executor: `syncJob`, `syncJobs`, `syncRun`, `syncRuns`, `syncLock`, `immediateTransferItem`, `syncD1Imported`
- `lookupD1Id`, `d1_databases`, and `CLOUDFLARE_ALLOW_LEGACY_SYNC` in `scripts/cf-deploy.mjs`
- The `d1_databases` block in `wrangler.example.jsonc`

Kept on purpose:

- File-index KV, and the file-event KV path used only when `BLOB` is missing.
- Scheduler key `syncScheduler`.
- Queue names `folder-sync` and `folder-sync-dlq`. Both consumers are always registered.
- `databaseConfigured` on the health response.
- Historical `REPORT-*.md` files. They still mention D1.

`POST /api/sync/import-events` now returns `{ scanned: 0 }`. There is no KV backlog to import once events are in R2.

Grep for `SYNC_DB`, `getD1Binding`, and `D1SyncStore` is empty outside historical `REPORT-*.md`. Remaining `folder-sync` hits are the queue name and the migration script's D1 database name.

## Migration script

From the repo root, after `pnpm install` (tsx has to resolve):

```
CF_ACCOUNT_ID=... CF_API_TOKEN=... R2_BUCKET=... \
  node scripts/migrate-d1-to-r2.mjs --backup ./folder-sync-backup.json
```

Optional `CF_R2_API_TOKEN` (defaults to `CF_API_TOKEN`). `--dry-run` writes the local backup and counts, and does not PUT. `--force` overwrites objects that already exist. The default is only-if-absent: HEAD the key, skip when it exists (GET when HEAD is 405 or 501). `--backup` is required.

The script looks up D1 database `folder-sync` by name, pages every sync table with `LIMIT/OFFSET`, and maps rows through `documentsFromD1`. The table list is the original nine plus `autoclean_state`. `sync_jobs.source_folders` becomes `sourceFolders` on the job JSON, as described above. `autoclean_state.last_run_at` becomes `.folder/autoclean/state.json` when the value is a finite number. A row with no `last_run_at` writes no clock object. A missing table or column matches `/no such (table|column)/i`. `readTable` then logs `source <table> 0 (table or column missing)` and returns `[]`. Any other error is rethrown. A future `lock_until` becomes a lock file whose token is also stored on the latest queued or running run. Non-zero historical counters become one synthetic stats event. Lease, version, and `job_configuration` are copied as stored. The script prints source rows per table, then written and skipped counts per object kind, then lists `.folder/`.

Importing the module does not read D1 or write R2. Executing it re-runs itself under `node --import tsx` so it can import `server/sync/r2-layout.ts`. No credentials are hardcoded.

## Tests

`pnpm test`: **310 passed, 0 failed.**

Static `it`/`test` count in the files named by `package.json`, on `origin/main` `ee37637`: **297**. This branch: **310**. Delta **+13**:

- `server/utils/r2-sync-store.test.ts` is new (11). Ten cover mapping, lock takeover, lease, etag conflict, concurrent stats, idempotency, eligibility, archive, and the reserved root name. One maps `source_folders` and `autoclean_state`, keeps invalid JSON and a missing `last_run_at` from throwing, and checks `isMissingRelationError`.
- `server/utils/autoclean.test.ts` adds one case: an archived processed event and an old success run are deleted together, and `failed` stays 0. The other 21 cases are main's. The policy describe is unchanged. The store cases run on `MemoryFolderBucket` and still assert the same deletes, the six-hour throttle, the 1000-row batch, the first-deletion clock, trash preview, the 50-item trash cap, and a failed trash delete.
- `app/utils/name-rules.test.ts` adds the case that reserves `.folder` only at the system root.

`server/utils/sync-p3.test.ts` still has main's 51 cases, including "sync folder selection" and "sync create form". Those cases were not deleted or weakened. The old SQL round-trip is an R2 bucket round-trip: a job with no `sourceFolders` reads back as `undefined`, `["a/","b"]` reads back as `["a","b"]`, and saving `[]` reads back as `undefined`. The in-flight resume still expects a full-disk cursor `"1"` to scan and copy 3 files when `sourceFolders` is absent.

Other edits to existing tests, not deletions to force a pass:

- `sync-p3.test.ts` no longer applies the SQL migrations. Those files are gone. One R2 round-trip covers jobs, locks, items, snapshots, leases, stop, and immediate completion. The legacy KV import case is now a store save/load. The outbox fault is `MemoryFolderBucket.failNext` on the event body key. System-write recovery stamps `updatedAt: 0` with an unconditional memory put. `eligibleReplayRun(...) ?? null` is used where the value can be undefined.
- The three poisoned-destination-head cases and the OpenList fetch-budget lines came from `origin/main` and are preserved. Folder selection and the create form came from `ee37637` and run on `MemorySyncStore` or `R2SyncStore`.
- `sync.test.ts` drives `MemorySyncStore`. The mirror case reuses `job1` so it does not collide with the copy case, expects `success`, and still expects `backup/old.bin` to remain. There is no snapshot of that extra file, so mirror has nothing to delete.
- `p2.test.ts` rejects a storage delete through `MemorySyncStore` instead of the KV job repository.

`pnpm lint` cannot run: the repo has no `eslint.config.*` on `origin/main` either, and `@nuxt/eslint` is not wired into `nuxt.config`. That failure is pre-existing. This branch adds no lint config.

## Risks

- **Unlock race.** R2 has no conditional delete. `unlockJob` deletes only after a re-read still shows its own released etag. A takeover that lands between that re-read and the delete can lose its new lock. The window is one isolate's turn after a release.
- **`deletedAt`.** `listDueJobs` and `countEnabledJobs` skip deleted jobs. The old SQL did not. Dead-letter eligibility still ignores `deletedAt`, matching the old SQL.
- **`renewRunLease`.** Returns true when this run is still the latest active run and the lock already covers `until`. SQLite reported `changes = 0` in that case and the old method returned false.
- **Errors.** The run JSON keeps the whole `errors` array. D1 stored only the last message.
- **Archive mismatch.** If the archive key already exists and its JSON differs, the live object is left in place. If this call created the copy and the live object then vanishes or changes, the new copy is deleted and the function returns false. Autoclean deletes both the live key and archive copies, so a retention delete is not hidden by a 30-day move.
- **Stats and idempotency pointers** are not archived. Event bodies are. `listFileEvents` of pending rows only sees live keys.
- **Claim check.** Replay eligibility is read before the conditional claim, not inside it. Two isolates can both observe eligibility before one claim wins.
- **File events without `BLOB`.** The KV recorder remains for tests and for a Worker that has no bucket. A deployed Worker with `BLOB` does not write those KV keys.
- **Scheduler KV** (`syncScheduler`) is still written. The sync path does not write job, run, or lock KV.
- **Import route** is a no-op. Callers that expected a KV scan now get `scanned: 0`.
- **Insert version.** A new run id is inserted even when the caller passes a non-zero version. The stored version is `expected + 1`. An update still 409s on a mismatch.
- **`getSyncStore`** builds a new `R2SyncStore` per call and shares one in-memory lock map per isolate. A different isolate does not see that map; it unlocks through `run.lockToken`.
