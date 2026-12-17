import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SCHEMA_VERSION, type SyncJob, type SyncRun, type TransferItem } from "../storage/types";
import { SyncRunVersionConflictError } from "../sync/store";
import { R2SyncStore } from "../sync/r2";
import { MemoryFolderBucket } from "../sync/r2-memory";
import { listAll, putJson, readJson } from "../sync/r2-bucket";
import { archiveOldRecords } from "../sync/r2-archive";
import { findEventByIdempotency, isReplayEligible, persistFileEvent } from "../sync/r2-journal";
import {
  ARCHIVE_BATCH,
  type RunDocument,
  archiveKey,
  archiveLockKey,
  autocleanStateKey,
  deadLetterKey,
  documentsFromD1,
  eventIdemKey,
  eventKey,
  itemKey,
  jobKey,
  jobLockKey,
  monthOf,
  runKey,
  safeObjectId,
  statsKey,
  syntheticStatsId,
} from "../sync/r2-layout";
import { isHiddenUserPath, isReservedSyncPrefix, isStateEntry } from "./state-folder";
import { nameIssue } from "../../app/utils/name-rules";
import {
  d1Rows,
  isMissingRelationError,
  parseMigrateArgs,
  r2ListPage,
  r2ObjectUrl,
  tablePageSql,
  tally,
} from "../../scripts/migrate-d1-to-r2.mjs";
import type { FileEvent } from "./file-events";

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

function job(overrides: Partial<SyncJob> = {}): SyncJob {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: "job-1",
    name: "Nightly",
    enabled: true,
    sourceStorageId: "primary",
    sourcePrefix: "docs",
    targetStorageId: "dest",
    targetPrefix: "backup",
    mode: "incremental",
    deletePolicy: "keep",
    conflict: "newer",
    includes: ["*"],
    excludes: ["*.tmp"],
    schedule: { kind: "interval", everyMinutes: 60 },
    eventTrigger: false,
    retries: 3,
    mirrorDeletes: false,
    deleteThreshold: 100,
    deleteSource: false,
    failedPaths: [],
    createdAt: NOW,
    updatedAt: NOW,
    nextRunAt: NOW,
    ...overrides,
  };
}

function run(overrides: Partial<SyncRun> = {}): SyncRun {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: "run-1",
    jobId: "job-1",
    trigger: "schedule",
    mode: "incremental",
    status: "running",
    phase: "scan",
    version: 0,
    startedAt: NOW,
    stats: { scanned: 0, copied: 0, skipped: 0, deleted: 0, failed: 0, bytes: 0 },
    errors: [],
    ...overrides,
  };
}

function item(overrides: Partial<TransferItem> = {}): TransferItem {
  return {
    id: "item-1",
    runId: "run-1",
    jobId: "job-1",
    sourcePath: "docs/a.txt",
    targetPath: "backup/a.txt",
    op: "put",
    status: "pending",
    size: 3,
    sourceVersion: "v1",
    targetVersion: null,
    attempts: 0,
    nextAttemptAt: null,
    error: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function event(overrides: Partial<FileEvent> = {}): FileEvent {
  return {
    schemaVersion: 1,
    id: "evt-1",
    idempotencyKey: "put:files:docs/a.txt:v1",
    op: "put",
    source: "api",
    bucketName: "files",
    path: "docs/a.txt",
    createdAt: NOW,
    status: "pending",
    attempts: 0,
    ...overrides,
  };
}

describe("D1 row mapping", () => {
  it("maps every table, a future lock, and one synthetic stats event", () => {
    const objects = documentsFromD1({
      sync_jobs: [{
        id: "job-1",
        name: "Nightly",
        enabled: 1,
        source_storage_id: "primary",
        source_prefix: "docs",
        target_storage_id: "dest",
        target_prefix: "backup",
        mode: "incremental",
        schedule_kind: "interval",
        schedule_every_minutes: 60,
        includes: JSON.stringify(["*"]),
        excludes: JSON.stringify(["*.tmp"]),
        conflict: "newer",
        delete_policy: "keep",
        mirror_deletes: 0,
        delete_threshold: 100,
        delete_source: 0,
        retries: 3,
        event_trigger: 0,
        weekly_full_verify: 0,
        paused_reason: null,
        next_run_at: NOW,
        failed_paths: "[]",
        created_at: NOW,
        updated_at: NOW,
        lock_until: NOW + 5_000,
      }],
      sync_runs: [
        {
          id: "run-old",
          job_id: "job-1",
          trigger: "schedule",
          mode: "incremental",
          status: "failed",
          phase: "done",
          version: 4,
          started_at: NOW - 10,
          finished_at: NOW - 5,
          error: "disk full",
          scanned: 0,
          copied: 0,
          skipped: 0,
          deleted: 0,
          failed: 0,
          bytes: 0,
          job_configuration: "[\"primary\"]",
          worker_token: null,
          worker_until: 0,
        },
        {
          id: "run-1",
          job_id: "job-1",
          trigger: "schedule",
          mode: "incremental",
          status: "running",
          phase: "transfer",
          version: 2,
          started_at: NOW,
          lease_until: NOW + 1_000,
          cursor: "12",
          scanned: 8,
          copied: 3,
          skipped: 1,
          deleted: 0,
          failed: 1,
          bytes: 90,
          job_configuration: "[\"primary\",\"docs\"]",
          worker_token: "worker-a",
          worker_until: NOW + 60_000,
          updated_at: NOW,
        },
      ],
      transfer_items: [{
        id: "item-1",
        run_id: "run-1",
        job_id: "job-1",
        source_path: "docs/a.txt",
        target_path: "backup/a.txt",
        op: "put",
        status: "pending",
        size: 3,
        source_version: "v1",
        target_version: null,
        attempts: 0,
        next_attempt_at: null,
        error: null,
        created_at: NOW,
        updated_at: NOW,
      }],
      sync_snapshots: [{
        job_id: "job-1",
        source_path: "docs/a.txt",
        target_path: "backup/a.txt",
        version: "v1",
        target_version: "t1",
        size: 3,
        synced_at: NOW,
      }],
      file_events: [{
        id: "evt-1",
        idempotency_key: "put:files:docs/a.txt:v1",
        payload: JSON.stringify(event()),
        status: "processed",
        created_at: NOW,
        retry_at: 0,
      }],
      file_event_deliveries: [{ event_id: "evt-1", job_id: "job-1", run_id: "run-1" }],
      file_event_outbox: [{ id: "ob-1", payload: "{}", committed: 1, retry_at: 0 }],
      system_write_log: [{
        id: "wr-1", bucket_name: "files", path: "files/a.txt", stage: "verified", payload: "{}", updated_at: NOW,
      }],
      sync_dead_letters: [{
        id: "dead-1", run_id: "run-1", created_at: NOW, replay_requested_at: null, replay_claim_until: 0, replayed_at: null,
      }],
    }, NOW);

    const byKind = tally(objects);
    assert.equal(byKind.jobs, 1);
    assert.equal(byKind.locks, 1);
    assert.equal(byKind.runs, 2);
    assert.equal(byKind.stats, 1);
    assert.equal(byKind.items, 1);
    assert.equal(byKind.snapshots, 1);
    assert.equal(byKind.events, 1);
    assert.equal(byKind.eventIdem, 1);
    assert.equal(byKind.deliveries, 1);
    assert.equal(byKind.outbox, 1);
    assert.equal(byKind.writeLog, 1);
    assert.equal(byKind.deadLetters, 1);

    const active = objects.find(object => object.key === runKey("run-1"))!.body as RunDocument;
    assert.equal(active.version, 2);
    assert.equal(active.jobConfiguration, "[\"primary\",\"docs\"]");
    assert.equal(active.workerToken, "worker-a");
    assert.equal(active.leaseUntil, NOW + 1_000);
    assert.equal(active.cursor, "12");
    assert.equal(active.lockToken, `migrated-${safeObjectId("job-1")}`);
    assert.equal("stats" in (active as object), false);
    const failed = objects.find(object => object.key === runKey("run-old"))!.body as RunDocument;
    assert.deepEqual(failed.errors, [{ path: "", message: "disk full" }]);
    assert.equal(failed.lockToken, null);
    const stats = objects.find(object => object.kind === "stats")!;
    assert.equal(stats.key, statsKey("run-1", syntheticStatsId("run-1")));
    assert.equal((stats.body as { copied: number; synthetic: boolean }).copied, 3);
    assert.equal((stats.body as { synthetic: boolean }).synthetic, true);
    assert.equal(objects.find(object => object.kind === "locks")!.key, jobLockKey("job-1"));
    assert.equal(objects.some(object => object.key === jobKey("job-1")), true);
    assert.equal(objects.some(object => object.key === itemKey("run-1", "item-1")), true);
    assert.equal(objects.some(object => object.key === eventKey("evt-1")), true);
    assert.equal(objects.some(object => object.key === eventIdemKey("put:files:docs/a.txt:v1")), true);
    assert.equal(objects.some(object => object.key === deadLetterKey("dead-1")), true);
  });

  it("skips an expired lock and hashes unsafe object ids", () => {
    const objects = documentsFromD1({
      sync_jobs: [{
        id: "job/odd",
        name: "Odd",
        enabled: 1,
        source_storage_id: "primary",
        source_prefix: "",
        target_storage_id: "dest",
        target_prefix: "",
        mode: "incremental",
        schedule_kind: "manual",
        includes: "[\"*\"]",
        excludes: "[]",
        conflict: "newer",
        delete_policy: "keep",
        created_at: NOW,
        updated_at: NOW,
        lock_until: NOW - 1,
      }],
      sync_runs: [{
        id: "run/odd",
        job_id: "job/odd",
        status: "running",
        started_at: NOW,
        scanned: 0,
        copied: 0,
        skipped: 0,
        deleted: 0,
        failed: 0,
        bytes: 0,
      }],
    }, NOW);
    assert.equal(objects.some(object => object.kind === "locks"), false);
    assert.equal(objects.some(object => object.kind === "stats"), false);
    assert.equal(objects.find(object => object.kind === "jobs")!.key, jobKey("job/odd"));
    assert.match(jobKey("job/odd"), /\/[a-f0-9]{64}\.json$/);
  });

  it("maps source_folders and autoclean_state, and tolerates a missing column or table", () => {
    const objects = documentsFromD1({
      sync_jobs: [{
        id: "scoped",
        name: "Scoped",
        enabled: 1,
        source_storage_id: "primary",
        source_prefix: "docs",
        source_folders: JSON.stringify(["photos", "docs/a"]),
        target_storage_id: "dest",
        target_prefix: "backup",
        mode: "incremental",
        schedule_kind: "manual",
        includes: "[\"*\"]",
        excludes: "[]",
        conflict: "newer",
        delete_policy: "keep",
        created_at: NOW,
        updated_at: NOW,
      }],
      autoclean_state: [{ id: 1, last_run_at: NOW - 1_000 }],
    }, NOW);
    const job = objects.find(object => object.kind === "jobs")!.body as SyncJob;
    assert.deepEqual(job.sourceFolders, ["photos", "docs/a"]);
    assert.equal(objects.find(object => object.kind === "autocleanState")!.key, autocleanStateKey());
    assert.deepEqual(objects.find(object => object.kind === "autocleanState")!.body, { lastRunAt: NOW - 1_000 });

    const missingColumn = documentsFromD1({
      sync_jobs: [{
        id: "old",
        target_storage_id: "dest",
        created_at: 1,
        updated_at: 1,
      }],
    }, NOW);
    assert.equal((missingColumn.find(object => object.kind === "jobs")!.body as SyncJob).sourceFolders, undefined);
    assert.equal(missingColumn.some(object => object.kind === "autocleanState"), false);

    const broken = documentsFromD1({
      sync_jobs: [{
        id: "broken",
        source_folders: "{",
        target_storage_id: "dest",
        created_at: 1,
        updated_at: 1,
      }],
      autoclean_state: [{ id: 1 }],
    }, NOW);
    assert.equal((broken.find(object => object.kind === "jobs")!.body as SyncJob).sourceFolders, undefined);
    assert.equal(broken.some(object => object.kind === "autocleanState"), false);
    assert.equal(isMissingRelationError(new Error("no such table: autoclean_state")), true);
    assert.equal(isMissingRelationError(new Error("D1 query failed: no such column: source_folders")), true);
    assert.equal(isMissingRelationError(new Error("HTTP 500")), false);
  });
});

describe("migration script helpers", () => {
  it("parses flags, pages only known tables, and reads both API shapes", () => {
    assert.deepEqual(parseMigrateArgs(["--backup", "out.json", "--dry-run"]), {
      backup: "out.json", dryRun: true, force: false,
    });
    assert.equal(parseMigrateArgs(["--backup=out.json", "--force"]).force, true);
    assert.throws(() => parseMigrateArgs(["--dry-run"]), /--backup/);
    assert.deepEqual(tablePageSql("sync_runs", 100, 200), {
      sql: "SELECT * FROM sync_runs LIMIT ? OFFSET ?",
      params: [100, 200],
    });
    assert.equal(tablePageSql("autoclean_state", 100, 0).sql, "SELECT * FROM autoclean_state LIMIT ? OFFSET ?");
    assert.throws(() => tablePageSql("users", 10, 0), /Unknown table/);
    assert.deepEqual(d1Rows({ result: [{ results: [{ id: "a" }] }] }), [{ id: "a" }]);
    assert.deepEqual(r2ListPage({
      result: [{ key: ".folder/a" }],
      result_info: { cursor: "c1", is_truncated: true },
    }), { objects: [{ key: ".folder/a" }], cursor: "c1", truncated: true });
    assert.deepEqual(r2ListPage({
      result: { objects: [{ key: ".folder/b" }], cursor: "", truncated: false },
    }).objects, [{ key: ".folder/b" }]);
    assert.match(r2ObjectUrl("acct", "bucket", ".folder/sync/jobs/a.json"), /objects\/\.folder%2Fsync%2Fjobs%2Fa\.json$/);
  });
});

describe("R2 sync store safeguards", () => {

  it("uses run listing metadata before loading bodies or stats and supports legacy records", async (t) => {
    const bucket = new MemoryFolderBucket();
    const store = new R2SyncStore(bucket);
    const task = job();
    await store.saveJob(task);
    const older = await store.saveRun(run({ id: "older", status: "success", startedAt: NOW - 1 }));
    const current = await store.saveRun(run({ id: "current" }));
    await store.incrementRunStats(current.id, { scanned: 4, copied: 2 });
    const legacy = await store.saveRun(run({ id: "legacy", jobId: "other", startedAt: NOW + 2 }));
    const legacyDoc = (await readJson<RunDocument>(bucket, runKey(legacy.id)))!.value;
    await bucket.put(runKey(legacy.id), JSON.stringify(legacyDoc));
    const immediate = await store.saveRun(run({ id: "immediate", trigger: "immediate", startedAt: NOW + 3 }));

    const get = t.mock.method(bucket, "get");
    const list = t.mock.method(bucket, "list");
    assert.equal((await store.getActiveRun(task.id))?.id, immediate.id);
    assert.deepEqual(get.mock.calls.map(call => call.arguments[0]), [runKey(legacy.id), runKey(immediate.id)]);
    assert.equal(list.mock.calls.some(call => call.arguments[0]?.prefix?.endsWith("/stats/")), false);

    get.mock.resetCalls();
    const warmStore = new R2SyncStore(bucket);
    assert.deepEqual((await warmStore.listRecentRunSummaries(2, true)).map(run => run.id), [legacy.id, current.id]);
    assert.deepEqual(get.mock.calls, []);

    const [listed] = await warmStore.listRuns(task.id, 1);
    assert.equal(listed.id, immediate.id);
    assert.equal(get.mock.calls.some(call => call.arguments[0] === runKey(older.id)), false);
    assert.equal(get.mock.calls.some(call => call.arguments[0] === runKey(current.id)), false);

    const syncRuns = await warmStore.listRecentRuns(2, true);
    assert.deepEqual(syncRuns.map(run => run.id), [legacy.id, current.id]);
    assert.equal(syncRuns[1].stats.copied, 2);

    await store.requestStop(current.id, "cancel");
    assert.equal((await store.getActiveRun(task.id))?.id, immediate.id);
    await store.saveRun({ ...immediate, status: "success" });
    assert.equal((await store.getActiveRun(task.id))?.stopRequested, "cancel");
    await store.saveRun({ ...current, status: "success" });
    assert.equal(await store.getActiveRun(task.id), null);

    await bucket.put(runKey(legacy.id), JSON.stringify({ ...legacyDoc, status: "success" }));
    assert.equal(await warmStore.getActiveRun(legacy.jobId), null);
  });

  it("rejects a second live lock and lets one expired takeover win", async () => {
    const bucket = new MemoryFolderBucket();
    const store = new R2SyncStore(bucket);
    await store.saveJob(job());
    const now = Date.now();
    const first = await Promise.all([
      store.tryLockJob("job-1", now + 10_000, now),
      store.tryLockJob("job-1", now + 10_000, now),
    ]);
    assert.deepEqual(first.filter(Boolean), [true]);
    const outsider = new R2SyncStore(bucket);
    await outsider.unlockJob("job-1");
    assert.ok(await bucket.head(jobLockKey("job-1")));

    await putJson(bucket, jobLockKey("job-1"), {
      token: "stale", until: now - 1, jobId: "job-1",
    }, (await readJson(bucket, jobLockKey("job-1")))!.etag);
    const takeover = await Promise.all([
      store.tryLockJob("job-1", now + 10_000, now),
      outsider.tryLockJob("job-1", now + 10_000, now),
    ]);
    assert.equal(takeover.filter(Boolean).length, 1);
    const winner = takeover[0] ? store : outsider;
    await winner.saveRun(run());
    await new R2SyncStore(bucket).unlockJob("job-1", now, "run-1");
    assert.equal(await bucket.head(jobLockKey("job-1")), null);
    assert.equal(await winner.tryLockJob("job-1", Date.now() + 10_000, Date.now()), true);
    await winner.unlockJob("job-1");
    assert.equal(await bucket.head(jobLockKey("job-1")), null);
  });

  it("claims, fences, and renews a run lease", async () => {
    const bucket = new MemoryFolderBucket();
    const store = new R2SyncStore(bucket);
    await store.saveJob(job());
    await store.saveRun(run());
    const now = Date.now();
    assert.equal(await store.tryClaimRun("run-1", "tok", now, now + 5_000), true);
    assert.equal(await store.tryClaimRun("run-1", "other", now, now + 5_000), false);
    await store.releaseRun("run-1", "nope");
    assert.equal(await store.tryClaimRun("run-1", "other", now, now + 5_000), false);
    await store.releaseRun("run-1", "tok");
    assert.equal(await store.tryClaimRun("run-1", "other", now + 6_000, now + 9_000), true);

    await store.tryLockJob("job-1", now + 1_000, now);
    assert.equal(await store.renewRunLease("run-1", "job-1", now + 1_000), true);
    assert.equal(await store.renewRunLease("run-1", "job-1", now + 30_000), true);
    await store.saveRun(run({ id: "run-2", startedAt: now + 1 }));
    assert.equal(await store.renewRunLease("run-1", "job-1", now + 40_000), false);
  });

  it("retries a lost etag and rejects a stale run version", async () => {
    const bucket = new MemoryFolderBucket();
    const store = new R2SyncStore(bucket);
    const task = job();
    await store.saveJob(task);
    await Promise.all([
      store.saveJob({ ...task, name: "A", updatedAt: NOW + 1 }),
      store.saveJob({ ...task, name: "B", updatedAt: NOW + 2 }),
    ]);
    const saved = await store.getJob("job-1");
    assert.ok(saved?.name === "A" || saved?.name === "B");

    const created = run();
    const raced = await Promise.allSettled([
      store.saveRun({ ...created }),
      store.saveRun({ ...created }),
    ]);
    assert.equal(raced.filter(result => result.status === "fulfilled").length, 1);
    const rejected = raced.find(result => result.status === "rejected");
    assert.ok(rejected && rejected.status === "rejected");
    assert.ok(rejected.reason instanceof SyncRunVersionConflictError);
    await assert.rejects(
      () => store.saveRun({ ...created, version: 0, status: "failed" }),
      SyncRunVersionConflictError,
    );
  });

  it("sums concurrent stat events without storing counters on the run", async () => {
    const bucket = new MemoryFolderBucket();
    const store = new R2SyncStore(bucket);
    await store.saveJob(job());
    await store.saveRun(run({ stats: { scanned: 2, copied: 0, skipped: 0, deleted: 0, failed: 0, bytes: 0 } }));
    await Promise.all(Array.from({ length: 20 }, () => store.incrementRunStats("run-1", { copied: 1, bytes: 4, totalFiles: 1, totalBytes: 4 })));
    const loaded = await store.getRun("run-1");
    assert.equal(loaded?.stats.scanned, 2);
    assert.equal(loaded?.stats.copied, 20);
    assert.equal(loaded?.stats.bytes, 80);
    assert.equal(loaded?.stats.totalFiles, 20);
    assert.equal(loaded?.stats.totalBytes, 80);
    const body = (await readJson<RunDocument>(bucket, runKey("run-1")))!.value;
    assert.equal("copied" in body, false);
    assert.equal("stats" in body, false);
    assert.equal(await store.incrementRunStats("missing", { copied: 1 }), null);
  });

  it("keeps file-event idempotency and dead-letter eligibility", async () => {
    const bucket = new MemoryFolderBucket();
    const store = new R2SyncStore(bucket);
    const task = job();
    await store.saveJob(task);
    await store.saveRun(run());
    const first = await persistFileEvent(bucket, event());
    const second = await persistFileEvent(bucket, event({ id: "evt-other", path: "other.txt" }));
    assert.equal(second.id, first.id);
    assert.equal(second.path, "docs/a.txt");
    const bodies = (await listAll(bucket, ".folder/events/"))
      .filter(object => /^\.folder\/events\/[^/]+\.json$/.test(object.key || ""));
    assert.equal(bodies.length, 1);
    assert.equal(await isReplayEligible(bucket, "run-1"), true);

    await store.saveJob({ ...task, deletedAt: NOW });
    assert.equal(await isReplayEligible(bucket, "run-1"), true);
    await store.saveJob({ ...task, targetPrefix: "changed" });
    assert.equal(await isReplayEligible(bucket, "run-1"), false);
    await store.saveJob(task);
    await store.saveRun(run({ id: "run-new", startedAt: NOW + 5 }));
    assert.equal(await isReplayEligible(bucket, "run-1"), false);
    assert.equal(await isReplayEligible(bucket, "run-new"), true);
    await store.requestStop("run-new", "pause");
    assert.equal(await isReplayEligible(bucket, "run-new"), false);
    await store.saveRun(run({ id: "run-now", trigger: "immediate", startedAt: NOW + 9 }));
    assert.equal(await isReplayEligible(bucket, "run-now"), false);
    await store.saveJob({ ...task, pausedReason: "Authentication failed" });
    await store.saveRun(run({ id: "run-paused-job", startedAt: NOW + 12 }));
    assert.equal(await isReplayEligible(bucket, "run-paused-job"), false);
  });

  it("archives aged records once, keeps run stats, and reads the archive", async () => {
    const bucket = new MemoryFolderBucket();
    const store = new R2SyncStore(bucket);
    const old = Date.now() - 40 * DAY;
    await store.saveJob(job());
    await store.saveRun(run({
      status: "success",
      phase: "done",
      startedAt: old,
      finishedAt: old,
      stats: { scanned: 4, copied: 4, skipped: 0, deleted: 0, failed: 0, bytes: 10 },
    }));
    await store.upsertItems([
      item({ id: "item-a", updatedAt: old, createdAt: old }),
      item({ id: "item-b", sourcePath: "docs/b.txt", updatedAt: old, createdAt: old }),
    ]);
    await persistFileEvent(bucket, event({
      id: "evt-old",
      status: "processed",
      createdAt: old,
      processedAt: old,
      idempotencyKey: "put:files:old:1",
    }));
    await persistFileEvent(bucket, event({ id: "evt-live", idempotencyKey: "put:files:live:1" }));
    await putJson(bucket, deadLetterKey("dead-old"), {
      id: "dead-old",
      runId: "run-1",
      createdAt: old,
      replayRequestedAt: null,
      replayClaimUntil: 0,
      replayedAt: old,
    }, "*");
    assert.equal(await archiveOldRecords(bucket, Date.now()), 4);
    assert.equal(await bucket.head(itemKey("run-1", "item-a")), null);
    assert.ok(await bucket.head(runKey("run-1")));
    assert.ok(await bucket.head(statsKey("run-1", syntheticStatsId("run-1"))));
    assert.equal(await bucket.head(eventKey("evt-old")), null);
    assert.ok(await bucket.head(eventIdemKey("put:files:old:1")));
    assert.equal((await findEventByIdempotency(bucket, "put:files:old:1"))?.id, "evt-old");
    assert.ok(await bucket.head(eventKey("evt-live")));
    assert.equal(await bucket.head(deadLetterKey("dead-old")), null);
    assert.equal((await store.listItems("run-1")).length, 2);
    assert.equal((await store.getRun("run-1"))?.stats.copied, 4);

    const batch = new MemoryFolderBucket();
    const batchStore = new R2SyncStore(batch);
    await batchStore.saveJob(job());
    await batchStore.saveRun(run({ status: "success", phase: "done", startedAt: old, finishedAt: old }));
    await batchStore.upsertItems(Array.from({ length: ARCHIVE_BATCH + 5 }, (_, index) => item({
      id: `item-${index}`,
      sourcePath: `docs/${String(index).padStart(3, "0")}.txt`,
      updatedAt: old,
      createdAt: old,
    })));
    assert.equal(await archiveOldRecords(batch, Date.now()), ARCHIVE_BATCH);
    const liveItems = (await listAll(batch, ".folder/sync/items/")).filter(object => object.key?.endsWith(".json"));
    assert.equal(liveItems.length, 5);
    assert.equal((await batchStore.listItems("run-1")).length, ARCHIVE_BATCH + 5);

    const held = new MemoryFolderBucket();
    const heldStore = new R2SyncStore(held);
    await heldStore.saveJob(job());
    await heldStore.saveRun(run({ status: "failed", phase: "done", startedAt: old, finishedAt: old }));
    await heldStore.upsertItems([item({ updatedAt: old })]);
    await putJson(held, archiveLockKey(), {
      token: "busy", until: Date.now() + 60_000, jobId: "archive",
    }, "*");
    assert.equal(await archiveOldRecords(held, Date.now()), 0);
    assert.ok(await held.head(itemKey("run-1", "item-1")));

    const clash = new MemoryFolderBucket();
    const clashStore = new R2SyncStore(clash);
    await clashStore.saveJob(job());
    await clashStore.saveRun(run({ status: "failed", phase: "done", startedAt: old, finishedAt: old }));
    await clashStore.upsertItems([item({ updatedAt: old })]);
    const archivedKey = archiveKey(itemKey("run-1", "item-1"), monthOf(old));
    await putJson(clash, archivedKey, { id: "different" }, "*");
    assert.equal(await archiveOldRecords(clash, Date.now()), 0);
    assert.ok(await clash.head(itemKey("run-1", "item-1")));
  });

  it("reserves only the root .folder name", () => {
    assert.equal(isHiddenUserPath("files", "files/.folder/sync/jobs/a.json"), true);
    assert.equal(isHiddenUserPath("files", ".folder/sync/jobs/a.json"), true);
    assert.equal(isHiddenUserPath("files", "files/photos/.folder/note.txt"), false);
    assert.equal(isStateEntry("backup/.folder/secret", "backup"), true);
    assert.equal(isStateEntry("backup/photos/.folder", "backup"), false);
    assert.equal(isReservedSyncPrefix(".folder"), true);
    assert.equal(isReservedSyncPrefix("files/.folder", "files"), true);
    assert.equal(isReservedSyncPrefix("photos/.folder", "files"), false);
    assert.equal(nameIssue(".folder", "folder", { atRoot: true }), "reserved");
    assert.equal(nameIssue(".folder", "folder", { atRoot: false }), null);
    assert.equal(nameIssue("notes", "folder", { atRoot: true }), null);
  });
});

it("schedules live items from metadata and still reads legacy bodies and long paths", async () => {
  const blob = new MemoryFolderBucket();
  const store = new R2SyncStore(blob);
  const fresh = item({ id: "fresh", sourcePath: "a", nextAttemptAt: NOW + 100 });
  const legacy = item({ id: "legacy", sourcePath: "b" });
  const long = item({ id: "long", sourcePath: "雪".repeat(500) });
  await store.upsertItems([fresh, long, item({ id: "done", status: "done" })]);
  await putJson(blob, itemKey(legacy.runId, legacy.id), legacy, "*");
  const reads: string[] = [];
  const lists: string[] = [];
  const get = blob.get.bind(blob);
  const list = blob.list.bind(blob);
  blob.get = async key => { reads.push(key); return get(key); };
  blob.list = async options => {
    if (options?.prefix) lists.push(options.prefix);
    return list({ ...options, limit: 1 });
  };
  const pending = await store.listPendingItems(fresh.runId);
  assert.deepEqual(pending.map(({ id, nextAttemptAt }) => [id, nextAttemptAt]), [
    ["fresh", NOW + 100], ["legacy", null], ["long", null],
  ]);
  assert.deepEqual(reads, [itemKey(legacy.runId, legacy.id), itemKey(long.runId, long.id)]);
  assert.equal(lists.length, 4);
  assert.ok(lists.every(prefix => prefix === ".folder/sync/items/run-1/"));

  lists.length = 0;
  assert.deepEqual(await store.getItem(fresh.id, fresh.runId), fresh);
  assert.equal(await store.getItem(fresh.id, "another-run"), null);
  assert.deepEqual(lists, []);
  await store.updateItem({ ...fresh, status: "done" });
  assert.deepEqual((await store.listPendingItems(fresh.runId)).map(row => row.id), ["legacy", "long"]);
});

it("reads run state without stats and sums both metadata and legacy contributions", async () => {
  const blob = new MemoryFolderBucket();
  const store = new R2SyncStore(blob);
  const active = await store.saveRun(run());
  const legacyKey = statsKey(active.id, "legacy");
  await putJson(blob, legacyKey, { id: "legacy", copied: 2, bytes: 7 }, "*");
  await store.incrementRunStats(active.id, { copied: 3, bytes: 11 });
  await store.requestStop(active.id, "cancel");

  const reads: string[] = [];
  const get = blob.get.bind(blob);
  blob.get = async key => { reads.push(key); return get(key); };
  assert.equal((await store.getRunState(active.id))?.stopRequested, "cancel");
  assert.deepEqual(reads, [runKey(active.id)]);
  reads.length = 0;
  const hydrated = await store.getRun(active.id);
  assert.equal(hydrated?.stats.copied, 5);
  assert.equal(hydrated?.stats.bytes, 18);
  assert.deepEqual(reads, [runKey(active.id), legacyKey]);
});

it("stops a pending batch at its requested size and resumes after its last item key", async (t) => {
  const blob = new MemoryFolderBucket();
  const store = new R2SyncStore(blob);
  await store.upsertItems([
    item({ id: "00", status: "done" }), item({ id: "01", nextAttemptAt: NOW + 100 }),
    item({ id: "02" }), item({ id: "03" }), item({ id: "04" }),
  ]);
  const list = blob.list.bind(blob);
  const calls = t.mock.method(blob, "list", options => list({ ...options, limit: 1 }));
  const first = await store.pendingBatch("run-1", 1, NOW);
  assert.deepEqual(first.items.map(row => row.id), ["02"]);
  assert.equal(first.nextAt, NOW + 100);
  assert.equal(calls.mock.callCount(), 3);
  const next = await store.pendingBatch("run-1", 1, NOW, first.items[0].id);
  assert.deepEqual(next.items.map(row => row.id), ["03"]);
  assert.equal(calls.mock.callCount(), 4);
  assert.equal(calls.mock.calls[3].arguments[0]?.startAfter, itemKey("run-1", "02"));
});
