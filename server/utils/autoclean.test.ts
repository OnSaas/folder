import { describe, it } from "node:test";
import assert from "node:assert/strict";

(globalThis as { createError?: (opts: { status?: number; message?: string }) => Error }).createError = (opts) => {
  const err = new Error(opts.message || "error") as Error & { statusCode?: number };
  err.statusCode = opts.status;
  return err;
};

import {
  AUTOCLEAN_LOG_BATCH,
  DEFAULT_AUTOCLEAN_SETTINGS,
  formatStorageSize,
  parseAutocleanSettings,
  pickExcess,
  pickExpiredTrash,
  planLogDeletions,
  planTrashPreview,
  resolveAutocleanSettings,
  shouldThrottle,
  type TrashCandidate,
} from "../../shared/utils/autoclean";
import { MemoryKv } from "../storage/memory";
import { setKvOverride, setJson } from "../storage/kv";
import { keys } from "../storage/keys";
import { MemoryDriver } from "../storage/drivers/memory";
import { setDriverOverride } from "../storage/drivers";
import { userRepository } from "../repositories/user";
import { bucketRepository } from "../repositories/bucket";
import { fileRepository } from "../repositories/file";
import { resetAutocleanMemory, setAutocleanDirectory } from "../autoclean/directory";
import { previewAutocleanTrash, readAutocleanSettings, runAutoclean, saveAutocleanSettings } from "../autoclean/run";
import { nudgeAutoclean, nudgeAutocleanFromPoll } from "../autoclean/nudge";
import { MemoryFolderBucket } from "../sync/r2-memory";
import { listAll } from "../sync/r2-bucket";
import { archiveOldRecords } from "../sync/r2-archive";
import {
  autocleanStateKey,
  deadLetterKey,
  deliveryKey,
  eventKey,
  itemKey,
  jobKey,
  outboxKey,
  runKey,
  snapshotKey,
  writeLogKey,
  type RunDocument,
} from "../sync/r2-layout";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 5, 1);
const OLD = NOW - 200 * DAY;
const RECENT = NOW - DAY;

const enabledLogs = {
  logsEnabled: true,
  logKeepCount: 10,
  logKeepDays: 180,
  trashEnabled: false,
  trashDays: 90,
};

describe("autoclean policy", () => {
  it("rejects out of range, fractional, and string values", () => {
    assert.equal(parseAutocleanSettings(null), null);
    assert.equal(parseAutocleanSettings([]), null);
    assert.equal(parseAutocleanSettings({ ...enabledLogs, logsEnabled: "true" }), null);
    assert.equal(parseAutocleanSettings({ ...enabledLogs, logKeepCount: 9 }), null);
    assert.equal(parseAutocleanSettings({ ...enabledLogs, logKeepCount: 10.5 }), null);
    assert.equal(parseAutocleanSettings({ ...enabledLogs, logKeepCount: "10" }), null);
    assert.equal(parseAutocleanSettings({ ...enabledLogs, logKeepDays: 0 }), null);
    assert.equal(parseAutocleanSettings({ ...enabledLogs, logKeepDays: 3651 }), null);
    assert.equal(parseAutocleanSettings({ ...enabledLogs, trashDays: -1 }), null);
    assert.ok(parseAutocleanSettings(enabledLogs));
  });

  it("uses the defaults for missing or invalid settings", () => {
    assert.deepEqual(resolveAutocleanSettings(null), DEFAULT_AUTOCLEAN_SETTINGS);
    assert.deepEqual(resolveAutocleanSettings({ logsEnabled: true }), DEFAULT_AUTOCLEAN_SETTINGS);
    assert.equal(DEFAULT_AUTOCLEAN_SETTINGS.logsEnabled, false);
    assert.equal(DEFAULT_AUTOCLEAN_SETTINGS.trashEnabled, false);
    assert.equal(DEFAULT_AUTOCLEAN_SETTINGS.logKeepCount, 1_000);
    assert.equal(DEFAULT_AUTOCLEAN_SETTINGS.logKeepDays, 90);
    assert.equal(DEFAULT_AUTOCLEAN_SETTINGS.trashDays, 30);
  });

  it("preserves saved settings with the previous retention values", () => {
    const saved = {
      logsEnabled: true,
      logKeepCount: 2_000,
      logKeepDays: 180,
      trashEnabled: true,
      trashDays: 90,
    };
    assert.deepEqual(resolveAutocleanSettings(saved), saved);
  });

  it("formats sizes as KB or MB", () => {
    assert.equal(formatStorageSize(0), "0 KB");
    assert.equal(formatStorageSize(500), "0.5 KB");
    assert.equal(formatStorageSize(1500), "1.5 KB");
    assert.equal(formatStorageSize(2_000_000), "2 MB");
  });

  it("keeps a record that is both recent and inside the count", () => {
    const cutoff = 1_000;
    const ids = pickExcess(
      [{ id: "edge", at: cutoff }, { id: "older", at: cutoff - 1 }, { id: "new", at: cutoff + 5 }],
      2,
      cutoff,
      10,
    );
    assert.deepEqual(ids, ["older"]);
  });

  it("counts failed sync runs toward the cap and excludes in-progress runs", () => {
    const records = [
      { id: "ok-old", at: 1, outcome: "success" as const },
      { id: "failed", at: 1, outcome: "failed" as const },
      { id: "error", at: 1, outcome: "failed" as const },
      { id: "running", at: 10, outcome: "active" as const },
      { id: "ok-new", at: 5, outcome: "success" as const },
    ];
    assert.deepEqual(planLogDeletions("sync-runs", records, 1, 0, 10), ["error", "failed", "ok-old"]);
    assert.deepEqual(planLogDeletions("file-events", records, 1, 0, 10), ["ok-old"]);
  });

  it("judges a folder by its own time and leaves a sibling alone", () => {
    const folder: TrashCandidate = {
      id: "folder", name: "Album", path: "files/Album", parentId: "root", type: "folder", size: 0, deletedAt: 10,
    };
    const child: TrashCandidate = {
      id: "child", name: "a.txt", path: "files/Album/a.txt", parentId: "folder", type: "text", size: 4, deletedAt: 1,
    };
    const sibling: TrashCandidate = {
      id: "note", name: "a-note.txt", path: "files/a-note.txt", parentId: "root", type: "text", size: 2, deletedAt: 1,
    };
    assert.deepEqual(pickExpiredTrash([folder, child, sibling], 5, 10), ["note"]);
    const preview = planTrashPreview([{ ...folder, deletedAt: 1 }, child], 5);
    assert.equal(preview.count, 1);
    assert.equal(preview.files, 1);
    assert.equal(preview.bytes, 4);
    assert.equal(preview.items[0]?.name, "Album");
    assert.deepEqual(pickExpiredTrash([folder, child, sibling], 5, 0), []);
  });

  it("skips a cleanup that ran inside the quiet period", () => {
    assert.equal(shouldThrottle(NOW, NOW + 60_000), true);
    assert.equal(shouldThrottle(NOW, NOW + 6 * 60 * 60 * 1000), false);
    assert.equal(shouldThrottle(null, NOW), false);
  });
});

type Ctx = {
  bucket: MemoryFolderBucket;
  writes: string[];
  driver: MemoryDriver;
};

const RUNS = /^\.folder\/sync\/runs\/[^/]+\.json$/;
const DEADS = /^\.folder\/sync\/dead-letters\/[^/]+\.json$/;
const ITEMS = /^\.folder\/sync\/items\/[^/]+\/[^/]+\.json$/;
const EVENTS = /^\.folder\/events\/[^/]+\.json$/;
const DELIVERIES = /^\.folder\/events\/[^/]+\/deliveries\/[^/]+\.json$/;
const WRITES = /^\.folder\/write-log\/[^/]+\.json$/;
const OUTBOX = /^\.folder\/outbox\/[^/]+\.json$/;
const JOBS = /^\.folder\/sync\/jobs\/[^/]+\.json$/;
const SNAPS = /^\.folder\/sync\/snapshots\/[^/]+\/[^/]+\.json$/;

async function put(bucket: MemoryFolderBucket, key: string, body: unknown) {
  const written = await bucket.put(key, JSON.stringify(body));
  if (!written) throw new Error(`put failed ${key}`);
}

async function docs<T>(bucket: MemoryFolderBucket, pattern: RegExp): Promise<T[]> {
  const rows: T[] = [];
  for (const object of await listAll(bucket, ".folder/")) {
    if (!object.key || !pattern.test(object.key)) continue;
    const text = await (await bucket.get(object.key))?.text?.();
    if (!text) continue;
    rows.push(JSON.parse(text) as T);
  }
  return rows;
}

async function ids(bucket: MemoryFolderBucket, pattern: RegExp) {
  return (await docs<{ id: string }>(bucket, pattern)).map((row) => row.id).sort();
}

async function count(bucket: MemoryFolderBucket, pattern: RegExp) {
  return (await docs(bucket, pattern)).length;
}

async function withStore(run: (ctx: Ctx) => Promise<void>) {
  const bucket = new MemoryFolderBucket();
  const runtime = globalThis as { __env__?: Record<string, unknown> };
  const previous = runtime.__env__;
  runtime.__env__ = { ...previous, BLOB: bucket };
  const kv = new MemoryKv();
  const writes: string[] = [];
  const original = kv.set.bind(kv);
  kv.set = async (key, value, opts) => {
    writes.push(key);
    await original(key, value, opts);
  };
  setKvOverride(kv);
  const driver = new MemoryDriver("primary");
  setDriverOverride("primary", driver);
  resetAutocleanMemory();
  setAutocleanDirectory(null);
  try {
    await run({ bucket, writes, driver });
  } finally {
    setAutocleanDirectory(null);
    setKvOverride(null);
    setDriverOverride("primary", null);
    resetAutocleanMemory();
    runtime.__env__ = previous;
  }
}

function runDoc(id: string, status: string, at: number): RunDocument {
  return {
    schemaVersion: 1,
    id,
    jobId: "job-keep",
    trigger: "manual",
    mode: "incremental",
    status: status as RunDocument["status"],
    phase: "done",
    version: 1,
    startedAt: at,
    finishedAt: at,
    errors: [],
    jobConfiguration: null,
    workerToken: null,
    workerUntil: 0,
    lockToken: null,
  };
}

async function insertRun(bucket: MemoryFolderBucket, id: string, status: string, at: number) {
  await put(bucket, runKey(id), runDoc(id, status, at));
}

async function stateCount(bucket: MemoryFolderBucket) {
  return (await bucket.head(autocleanStateKey())) ? 1 : 0;
}

async function seedOwner() {
  const now = Date.now();
  await setJson(keys.owner(), "owner");
  await userRepository.create({ id: "owner", name: "Owner", createdAt: now });
  await bucketRepository.create({
    id: "bucket-owner", name: "files", userId: "owner", size: 0, count: 0, createdAt: now, updatedAt: now,
  });
}

async function seedTrashed(driver: MemoryDriver, input: {
  id: string; name: string; path: string; parentId: string; type: string; size: number; deletedAt: number;
}) {
  await fileRepository.create({
    id: input.id,
    name: input.name,
    contentType: input.type === "folder" ? "folder" : "text/plain",
    type: input.type,
    size: input.size,
    path: input.path,
    count: 0,
    parentId: input.parentId,
    bucketName: "files",
    userId: "owner",
    createdAt: input.deletedAt,
    updatedAt: input.deletedAt,
    deletedAt: input.deletedAt,
  });
  if (input.type !== "folder") {
    await driver.put(input.path, new Uint8Array(input.size || 1), { contentType: "text/plain" });
  }
}

describe("autoclean store", () => {
  it("does nothing and writes nothing while both switches are off", async () => {
    await withStore(async ({ bucket, writes }) => {
      await put(bucket, jobKey("job-keep"), { id: "job-keep", targetStorageId: "backup", createdAt: OLD, updatedAt: OLD });
      await insertRun(bucket, "old-success", "success", OLD);
      await insertRun(bucket, "failed", "failed", OLD);
      await put(bucket, deadLetterKey("dead-1"), { id: "dead-1", runId: null, createdAt: OLD, replayRequestedAt: null, replayClaimUntil: 0, replayedAt: null });
      const settingsWrites = writes.length;
      const result = await runAutoclean(NOW);
      assert.equal(result.skipped, "disabled");
      assert.equal(await count(bucket, RUNS), 2);
      assert.equal(await count(bucket, JOBS), 1);
      assert.equal(await count(bucket, DEADS), 1);
      assert.equal(await stateCount(bucket), 0);
      assert.equal(writes.length, settingsWrites);
      assert.deepEqual(await readAutocleanSettings(), DEFAULT_AUTOCLEAN_SETTINGS);
    });
  });

  it("applies both limits to failed sync runs and dead letters while protecting active runs", async () => {
    await withStore(async ({ bucket }) => {
      await put(bucket, jobKey("job-keep"), { id: "job-keep", targetStorageId: "backup", createdAt: OLD, updatedAt: OLD });
      await put(bucket, snapshotKey("job-keep", "a"), {
        jobId: "job-keep", sourcePath: "a", targetPath: "b", version: "1", size: 4, syncedAt: OLD,
      });
      for (let i = 0; i < 12; i += 1) {
        const id = `recent-${String(i).padStart(2, "0")}`;
        const status = i === 0 || i === 10 ? "failed" : i === 1 || i === 11 ? "error" : "success";
        await insertRun(bucket, id, status, RECENT + i * 1000);
      }
      await insertRun(bucket, "old-success", "success", OLD);
      await insertRun(bucket, "run-failed", "failed", OLD);
      await insertRun(bucket, "run-error", "error", OLD);
      await insertRun(bucket, "run-queued", "queued", OLD);
      await insertRun(bucket, "run-running", "running", OLD);
      await insertRun(bucket, "run-partial", "partial", OLD);
      await insertRun(bucket, "run-cancelled", "cancelled", OLD);
      async function item(id: string, runId: string, status: string, at: number) {
        await put(bucket, itemKey(runId, id), {
          id, runId, jobId: "job-keep", sourcePath: "a", targetPath: "b", op: "put", status, size: 1,
          sourceVersion: "v", attempts: 0, createdAt: at, updatedAt: at,
        });
      }
      await item("ti-kept", "recent-11", "done", RECENT);
      await item("ti-done", "old-success", "done", OLD);
      await item("ti-failed", "old-success", "failed", OLD);
      await item("ti-orphan-old", "missing", "done", OLD);
      await item("ti-orphan-new", "missing", "done", RECENT);
      async function event(id: string, status: string, at: number) {
        await put(bucket, eventKey(id), {
          schemaVersion: 1, id, idempotencyKey: `k-${id}`, op: "put", source: "web", bucketName: "files",
          path: `${id}.txt`, createdAt: at, status, attempts: 1, processedAt: status === "processed" ? at : null,
        });
      }
      for (let i = 0; i < 12; i += 1) await event(`ev-${String(i).padStart(2, "0")}`, "processed", RECENT + i * 1000);
      await event("ev-old", "processed", OLD);
      await event("ev-failed", "failed", OLD);
      await event("ev-pending", "pending", OLD);
      await put(bucket, deliveryKey("ev-old", "job-keep"), { eventId: "ev-old", jobId: "job-keep", runId: "old-success" });
      await put(bucket, deliveryKey("ev-11", "job-keep"), { eventId: "ev-11", jobId: "job-keep", runId: "old-success" });
      async function write(id: string, stage: string, at: number) {
        await put(bucket, writeLogKey(id), { id, bucketName: "files", path: "files/a", stage, payload: "{}", updatedAt: at });
      }
      for (let i = 0; i < 12; i += 1) await write(`wr-${String(i).padStart(2, "0")}`, "completed", RECENT + i * 1000);
      await write("wr-old", "completed", OLD);
      await write("wr-conflict", "conflict", OLD);
      await write("wr-prepared", "prepared", OLD);
      async function outbox(id: string, committed: number, at: number) {
        await put(bucket, outboxKey(id), { id, payload: "{}", committed, retryAt: at });
      }
      await outbox("ob-old", 1, OLD);
      await outbox("ob-new", 1, RECENT);
      await outbox("ob-open", 0, OLD);
      async function dead(id: string, runId: string | null, at: number) {
        await put(bucket, deadLetterKey(id), {
          id, runId, createdAt: at, replayRequestedAt: null, replayClaimUntil: 0, replayedAt: null,
        });
      }
      for (let i = 0; i < 12; i += 1) await dead(`dead-${String(i).padStart(2, "0")}`, "run-failed", RECENT + i * 1000);
      await dead("dead-old", null, OLD);
      await dead("dead-queued", "run-queued", OLD);
      await dead("dead-running", "run-running", OLD);

      assert.ok(await saveAutocleanSettings(enabledLogs));
      const result = await runAutoclean(NOW);
      assert.equal(result.deletedLogs > 0, true);
      assert.equal(result.failed, 0);

      const runs = new Set(await ids(bucket, RUNS));
      for (let i = 2; i < 12; i += 1) assert.ok(runs.has(`recent-${String(i).padStart(2, "0")}`));
      assert.equal(runs.has("recent-00"), false);
      assert.equal(runs.has("recent-01"), false);
      assert.equal(runs.has("old-success"), false);
      for (const id of ["run-failed", "run-error"]) assert.equal(runs.has(id), false);
      for (const id of ["run-queued", "run-running", "run-partial", "run-cancelled"]) assert.ok(runs.has(id));
      assert.equal(await count(bucket, JOBS), 1);
      assert.equal(await count(bucket, SNAPS), 1);
      assert.deepEqual(await ids(bucket, DEADS), [
        "dead-02", "dead-03", "dead-04", "dead-05", "dead-06", "dead-07",
        "dead-08", "dead-09", "dead-10", "dead-11", "dead-queued", "dead-running",
      ]);

      const items = new Set(await ids(bucket, ITEMS));
      assert.ok(items.has("ti-kept"));
      assert.ok(items.has("ti-failed"));
      assert.ok(items.has("ti-orphan-new"));
      assert.equal(items.has("ti-done"), false);
      assert.equal(items.has("ti-orphan-old"), false);

      const events = new Set(await ids(bucket, EVENTS));
      assert.equal(events.has("ev-00"), false);
      assert.equal(events.has("ev-01"), false);
      assert.equal(events.has("ev-old"), false);
      assert.ok(events.has("ev-11"));
      assert.ok(events.has("ev-failed"));
      assert.ok(events.has("ev-pending"));
      const deliveries = await docs<{ eventId: string }>(bucket, DELIVERIES);
      assert.equal(deliveries.length, 1);
      assert.equal(deliveries.filter((row) => row.eventId === "ev-11").length, 1);

      const writes = new Set(await ids(bucket, WRITES));
      assert.equal(writes.has("wr-old"), false);
      assert.ok(writes.has("wr-11"));
      assert.ok(writes.has("wr-conflict"));
      assert.ok(writes.has("wr-prepared"));
      const out = new Set(await ids(bucket, OUTBOX));
      assert.ok(out.has("ob-old"));
      assert.ok(out.has("ob-new"));
      assert.ok(out.has("ob-open"));
      assert.equal(await stateCount(bucket), 1);
    });
  });

  it("does not delete when the last cleanup is still inside six hours", async () => {
    await withStore(async ({ bucket, writes }) => {
      await insertRun(bucket, "old-success", "success", OLD);
      await put(bucket, autocleanStateKey(), { lastRunAt: NOW - 60_000 });
      await saveAutocleanSettings(enabledLogs);
      writes.length = 0;
      const result = await runAutoclean(NOW);
      assert.equal(result.skipped, "throttled");
      assert.equal(await count(bucket, RUNS), 1);
      const clock = await docs<{ lastRunAt: number }>(bucket, new RegExp(`^${autocleanStateKey().replace(/[.]/g, "\\.")}$`));
      assert.equal(clock[0]?.lastRunAt, NOW - 60_000);
      assert.deepEqual(writes, []);
    });
  });

  it("expires failed runs and dead letters by age even below the count limit", async () => {
    await withStore(async ({ bucket }) => {
      await insertRun(bucket, "old-failed", "failed", OLD);
      await insertRun(bucket, "old-error", "error", OLD);
      await insertRun(bucket, "recent-failed", "failed", RECENT);
      await put(bucket, deadLetterKey("old-dead"), { id: "old-dead", runId: null, createdAt: OLD, replayRequestedAt: null, replayClaimUntil: 0, replayedAt: null });
      await put(bucket, deadLetterKey("recent-dead"), { id: "recent-dead", runId: null, createdAt: RECENT, replayRequestedAt: null, replayClaimUntil: 0, replayedAt: null });

      await saveAutocleanSettings(enabledLogs);
      assert.deepEqual(await runAutoclean(NOW), {
        skipped: null, deletedLogs: 3, deletedTrash: 0, failed: 0,
      });
      assert.deepEqual(await ids(bucket, RUNS), ["recent-failed"]);
      assert.deepEqual(await ids(bucket, DEADS), ["recent-dead"]);
    });
  });

  it("stops at the batch limit and continues on a later run", async () => {
    await withStore(async ({ bucket }) => {
      for (let i = 0; i < AUTOCLEAN_LOG_BATCH + 5; i += 1) await insertRun(bucket, `run-${String(i).padStart(4, "0")}`, "success", OLD + i);
      await insertRun(bucket, "run-running", "running", OLD);
      await saveAutocleanSettings({ ...enabledLogs, logKeepCount: 10, logKeepDays: 1 });
      const first = await runAutoclean(NOW);
      assert.equal(first.deletedLogs, AUTOCLEAN_LOG_BATCH);
      const runs = await docs<{ status: string }>(bucket, RUNS);
      assert.equal(runs.filter((row) => row.status === "success").length, 5);
      assert.equal(runs.filter((row) => row.status === "running").length, 1);
      const second = await runAutoclean(NOW + 7 * 60 * 60 * 1000);
      assert.equal(second.deletedLogs, 5);
      const after = await docs<{ status: string }>(bucket, RUNS);
      assert.equal(after.filter((row) => row.status === "success").length, 0);
      assert.equal(after.filter((row) => row.status === "running").length, 1);
    });
  });

  it("creates the clock table on the first real deletion when the migration was not applied", async () => {
    await withStore(async ({ bucket }) => {
      await insertRun(bucket, "old-success", "success", OLD);
      await saveAutocleanSettings({ ...enabledLogs, logKeepDays: 1 });
      assert.equal(await stateCount(bucket), 0);
      await runAutoclean(NOW);
      assert.equal(await count(bucket, RUNS), 0);
      assert.equal(await stateCount(bucket), 1);
    });
  });

  it("leaves the clock unset when there is nothing to remove", async () => {
    await withStore(async ({ bucket, writes }) => {
      await insertRun(bucket, "fresh", "success", RECENT);
      await saveAutocleanSettings(enabledLogs);
      writes.length = 0;
      const result = await runAutoclean(NOW);
      assert.equal(result.skipped, "idle");
      assert.equal(await stateCount(bucket), 0);
      assert.equal(writes.some((key) => key === keys.autoclean()), false);
    });
  });

  it("refuses an illegal save and does not delete on a legal save", async () => {
    await withStore(async ({ bucket }) => {
      await insertRun(bucket, "old-success", "success", OLD);
      assert.equal(await saveAutocleanSettings({ ...enabledLogs, logKeepCount: 9 }), null);
      assert.equal(await saveAutocleanSettings({ ...enabledLogs, trashDays: "30" }), null);
      const saved = await saveAutocleanSettings({ ...enabledLogs, trashEnabled: true, trashDays: 30 });
      assert.equal(saved?.trashEnabled, true);
      assert.equal(await count(bucket, RUNS), 1);
      assert.equal(await stateCount(bucket), 0);
    });
  });

  it("previews expired trash without deleting it", async () => {
    await withStore(async ({ bucket, driver }) => {
      await seedOwner();
      await seedTrashed(driver, {
        id: "old-file", name: "notes.txt", path: "files/notes.txt", parentId: "root", type: "text", size: 1500, deletedAt: OLD,
      });
      await seedTrashed(driver, {
        id: "new-file", name: "today.txt", path: "files/today.txt", parentId: "root", type: "text", size: 20, deletedAt: RECENT,
      });
      const preview = await previewAutocleanTrash(90, NOW);
      assert.equal(preview?.count, 1);
      assert.equal(preview?.items[0]?.name, "notes.txt");
      assert.equal(preview?.items[0]?.size, 1500);
      assert.equal(await fileRepository.get("old-file") !== null, true);
      assert.equal(await driver.head("files/notes.txt") !== null, true);
      assert.equal(await stateCount(bucket), 0);
    });
  });

  it("purges expired top-level trash, including a folder tree, and leaves the rest", async () => {
    await withStore(async ({ driver }) => {
      await seedOwner();
      await seedTrashed(driver, {
        id: "old-folder", name: "Album", path: "files/Album", parentId: "root", type: "folder", size: 0, deletedAt: OLD,
      });
      await seedTrashed(driver, {
        id: "old-child", name: "a.txt", path: "files/Album/a.txt", parentId: "old-folder", type: "text", size: 4, deletedAt: RECENT,
      });
      await seedTrashed(driver, {
        id: "fresh-folder", name: "Keep", path: "files/Keep", parentId: "root", type: "folder", size: 0, deletedAt: RECENT,
      });
      await seedTrashed(driver, {
        id: "fresh-child", name: "old.txt", path: "files/Keep/old.txt", parentId: "fresh-folder", type: "text", size: 3, deletedAt: OLD,
      });
      await seedTrashed(driver, {
        id: "fresh-file", name: "stay.txt", path: "files/stay.txt", parentId: "root", type: "text", size: 8, deletedAt: RECENT,
      });
      await saveAutocleanSettings({ ...enabledLogs, logsEnabled: false, trashEnabled: true, trashDays: 90 });
      const result = await runAutoclean(NOW);
      assert.equal(result.deletedTrash, 1);
      assert.equal(await fileRepository.get("old-folder"), null);
      assert.equal(await fileRepository.get("old-child"), null);
      assert.equal(await driver.head("files/Album/a.txt"), null);
      assert.ok(await fileRepository.get("fresh-folder"));
      assert.ok(await fileRepository.get("fresh-child"));
      assert.ok(await driver.head("files/Keep/old.txt"));
      assert.ok(await fileRepository.get("fresh-file"));
    });
  });

  it("purges at most 50 trash items in one pass", async () => {
    await withStore(async ({ driver }) => {
      await seedOwner();
      for (let i = 0; i < 55; i += 1) {
        await seedTrashed(driver, {
          id: `t-${String(i).padStart(2, "0")}`,
          name: `f-${i}.txt`,
          path: `files/f-${i}.txt`,
          parentId: "root",
          type: "text",
          size: 10,
          deletedAt: OLD + i,
        });
      }
      await saveAutocleanSettings({ ...enabledLogs, logsEnabled: false, trashEnabled: true, trashDays: 90 });
      const result = await runAutoclean(NOW);
      assert.equal(result.deletedTrash, 50);
      assert.equal((await fileRepository.listTrash("owner")).length, 5);
    });
  });

  it("keeps going when one trash item cannot be removed", async () => {
    await withStore(async ({ bucket, driver }) => {
      await seedOwner();
      await seedTrashed(driver, {
        id: "bad", name: "bad.txt", path: "files/bad.txt", parentId: "root", type: "text", size: 4, deletedAt: OLD,
      });
      const original = driver.delete.bind(driver);
      driver.delete = async (path: string) => {
        if (path.includes("bad.txt")) throw new Error("disk");
        return original(path);
      };
      await saveAutocleanSettings({ ...enabledLogs, logsEnabled: false, trashEnabled: true, trashDays: 1 });
      const blocked = await runAutoclean(NOW);
      assert.equal(blocked.deletedTrash, 0);
      assert.equal(blocked.failed, 1);
      assert.ok(await fileRepository.get("bad"));
      assert.equal(await stateCount(bucket), 0);

      await seedTrashed(driver, {
        id: "good", name: "good.txt", path: "files/good.txt", parentId: "root", type: "text", size: 4, deletedAt: OLD + 1,
      });
      const mixed = await runAutoclean(NOW);
      assert.equal(mixed.deletedTrash, 1);
      assert.equal(mixed.failed, 1);
      assert.equal(await fileRepository.get("good"), null);
      assert.ok(await fileRepository.get("bad"));
      assert.equal(await driver.head("files/good.txt"), null);
    });
  });

  it("coalesces polling wakeups while leaving mutation wakeups available", async (t) => {
    const clock = t.mock.method(Date, "now", () => NOW);
    let reads = 0;
    setAutocleanDirectory({
      async readSettings() { reads++; return null; },
      async writeSettings() {},
      async readState() { return null; },
      async writeState() {},
      async listLogs() { return []; },
      async deleteLogs() { return { deleted: [], failed: [] }; },
      async listTrash() { return []; },
      async purgeTrash() { return { deleted: [], failed: [] }; },
    });
    try {
      const tasks: Promise<unknown>[] = [];
      const event = { context: { waitUntil: (task: Promise<unknown>) => tasks.push(task) } };
      await Promise.all([nudgeAutocleanFromPoll(event), nudgeAutocleanFromPoll(event)]);
      await Promise.all(tasks);
      assert.equal(tasks.length, 1);
      assert.equal(reads, 1);

      await nudgeAutoclean();
      assert.equal(reads, 2);

      clock.mock.mockImplementation(() => NOW + 5_000);
      await nudgeAutocleanFromPoll(event);
      await Promise.all(tasks);
      assert.equal(reads, 3);
    } finally {
      setAutocleanDirectory(null);
    }
  });

  it("does not fail the caller when cleanup throws", async () => {
    setAutocleanDirectory({
      async readSettings() {
        throw new Error("settings down");
      },
      async writeSettings() {},
      async readState() { return null; },
      async writeState() {},
      async listLogs() { return []; },
      async deleteLogs() { return { deleted: [], failed: [] }; },
      async listTrash() { return []; },
      async purgeTrash() { return { deleted: [], failed: [] }; },
    });
    try {
      let status = "pending";
      await nudgeAutoclean();
      status = "ok";
      assert.equal(status, "ok");
    } finally {
      setAutocleanDirectory(null);
    }
  });

  it("deletes an archived copy when retention and the 30-day archive both match", async () => {
    await withStore(async ({ bucket }) => {
      await insertRun(bucket, "old-success", "success", OLD);
      await put(bucket, eventKey("ev-old"), {
        schemaVersion: 1, id: "ev-old", idempotencyKey: "k-old", op: "put", source: "web", bucketName: "files",
        path: "old.txt", createdAt: OLD, status: "processed", attempts: 1, processedAt: OLD,
      });
      assert.equal(await archiveOldRecords(bucket, NOW) > 0, true);
      assert.equal(await bucket.head(eventKey("ev-old")), null);
      const archived = (await listAll(bucket, ".folder/archive/")).filter((object) => object.key?.endsWith("/events/ev-old.json"));
      assert.equal(archived.length, 1);
      await saveAutocleanSettings({ ...enabledLogs, logKeepCount: 10, logKeepDays: 30 });
      const result = await runAutoclean(NOW);
      assert.equal(result.failed, 0);
      assert.equal(result.deletedLogs >= 2, true);
      assert.equal(await bucket.head(runKey("old-success")), null);
      assert.equal((await listAll(bucket, ".folder/archive/")).some((object) => object.key?.includes("ev-old")), false);
    });
  });
});
