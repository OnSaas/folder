import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { SCHEMA_VERSION } from "../storage/types";
import type { SyncJob, SyncRun, TransferItem } from "../storage/types";
import { MemorySyncStore } from "../sync/store";
import { R2SyncStore } from "../sync/r2";
import { MemoryFolderBucket } from "../sync/r2-memory";
import { listAll, putJson } from "../sync/r2-bucket";
import type { StoredFileEvent } from "../sync/r2-layout";
import {
  archiveKey,
  deadLetterKey,
  deliveryKey,
  eventIdemKey,
  eventKey,
  itemKey,
  monthOf,
  runKey,
  snapshotKey,
  statsKey,
} from "../sync/r2-layout";
import { setSyncStoreOverride } from "../sync/runtime";
import {
  clearFileEvents,
  deleteFileEvent,
  listFileEvents,
  markFileEventFailed,
  markFileEventProcessed,
  recordFileEvent,
} from "./file-events";
import { clearActivityRecords, clearTransferRecords, removeActivityRecord, removeTransferRecord } from "../sync/transfer-records";
import { MemoryKv } from "../storage/memory";
import { getJson, setKvOverride } from "../storage/kv";
import { keys } from "../storage/keys";

(globalThis as { createError?: (opts: { status?: number; message?: string }) => Error }).createError = (opts) => {
  const err = new Error(opts.message || "error") as Error & { statusCode?: number; status?: number };
  err.statusCode = opts.status;
  err.status = opts.status;
  return err;
};

const NOW = 1_700_000_000_000;
const MONTH = monthOf(NOW);

function job(id = "job-1"): SyncJob {
  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    name: `Job ${id}`,
    enabled: true,
    sourceStorageId: "primary",
    sourcePrefix: "docs",
    targetStorageId: "dest",
    targetPrefix: "backup",
    mode: "incremental",
    deletePolicy: "keep",
    conflict: "newer",
    includes: ["*"],
    excludes: [],
    schedule: { kind: "manual" },
    eventTrigger: false,
    retries: 3,
    mirrorDeletes: false,
    deleteThreshold: 100,
    deleteSource: false,
    failedPaths: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function run(overrides: Partial<SyncRun> = {}): SyncRun {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: "run-1",
    jobId: "job-1",
    trigger: "manual",
    mode: "incremental",
    status: "success",
    phase: "done",
    version: 0,
    startedAt: NOW,
    finishedAt: NOW + 1_000,
    stats: { scanned: 0, copied: 0, skipped: 0, deleted: 0, failed: 0, bytes: 0 },
    errors: [],
    ...overrides,
  };
}

function item(id: string, runId: string, status: TransferItem["status"], overrides: Partial<TransferItem> = {}): TransferItem {
  return {
    id,
    runId,
    jobId: "job-1",
    sourcePath: `docs/${id}.txt`,
    targetPath: `backup/${id}.txt`,
    op: "put",
    status,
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

function event(overrides: Partial<StoredFileEvent> = {}): StoredFileEvent {
  return {
    schemaVersion: 1,
    id: "evt-1",
    idempotencyKey: "put:files:docs/a.txt:v1",
    op: "put",
    source: "api",
    bucketName: "files",
    path: "docs/a.txt",
    createdAt: NOW,
    status: "processed",
    attempts: 1,
    processedAt: NOW,
    retryAt: 0,
    ...overrides,
  };
}

async function seedRun(bucket: MemoryFolderBucket, doc: SyncRun) {
  await putJson(bucket, runKey(doc.id), {
    schemaVersion: 1,
    id: doc.id,
    jobId: doc.jobId,
    trigger: doc.trigger,
    mode: doc.mode,
    status: doc.status,
    phase: doc.phase,
    version: 1,
    startedAt: doc.startedAt,
    finishedAt: doc.finishedAt,
    errors: [],
    jobConfiguration: null,
    workerToken: null,
    workerUntil: 0,
    lockToken: null,
  }, "*");
  await putJson(bucket, statsKey(doc.id, "st-1"), {
    id: "st-1", scanned: 4, copied: 2, skipped: 1, deleted: 0, failed: 1, bytes: 12, at: NOW,
  }, "*");
}

async function seedEvent(bucket: MemoryFolderBucket, doc: StoredFileEvent, opts: { deliveries?: boolean } = {}) {
  await putJson(bucket, eventKey(doc.id), doc, "*");
  await putJson(bucket, eventIdemKey(doc.idempotencyKey), {
    eventId: doc.id, idempotencyKey: doc.idempotencyKey,
  }, "*");
  if (opts.deliveries) {
    await putJson(bucket, deliveryKey(doc.id, "job-1"), {
      eventId: doc.id, jobId: "job-1", runId: "run-1",
    }, "*");
  }
}

async function withBucket(fn: (bucket: MemoryFolderBucket) => Promise<void>) {
  const bucket = new MemoryFolderBucket();
  const runtime = globalThis as { __env__?: Record<string, unknown> };
  const previous = runtime.__env__;
  runtime.__env__ = { ...previous, BLOB: bucket };
  try {
    await fn(bucket);
  } finally {
    runtime.__env__ = previous;
  }
}

async function withoutBlob(fn: () => Promise<void>) {
  const runtime = globalThis as { __env__?: Record<string, unknown> };
  const previous = runtime.__env__;
  const next = { ...previous };
  delete next.BLOB;
  runtime.__env__ = next;
  try {
    await fn();
  } finally {
    runtime.__env__ = previous;
  }
}

async function keysWithPrefix(bucket: MemoryFolderBucket, prefix: string) {
  return (await listAll(bucket, prefix)).map(object => object.key || "").sort();
}

describe("manual transfer record deletion", () => {
  it("deletes a finished run with its stats, items, dead letters, and archive copies only", async () => {
    const bucket = new MemoryFolderBucket();
    const store = new R2SyncStore(bucket);
    await store.saveJob(job());
    await store.saveJob(job("job-2"));
    await seedRun(bucket, run({ status: "success", stats: { scanned: 4, copied: 2, skipped: 1, deleted: 0, failed: 1, bytes: 12 } }));
    await seedRun(bucket, run({ id: "run-2", jobId: "job-2", status: "failed" }));
    await store.upsertItems([
      item("item-done", "run-1", "done"),
      item("item-failed", "run-1", "failed"),
      item("item-pending", "run-1", "pending"),
      item("item-other", "run-2", "done"),
    ]);
    await putJson(bucket, itemKey("run-1", "item-arch"), item("item-arch", "run-1", "failed"), "*");
    await putJson(bucket, archiveKey(itemKey("run-1", "item-arch"), MONTH), item("item-arch", "run-1", "failed"), "*");
    await putJson(bucket, archiveKey(itemKey("run-2", "item-other"), MONTH), item("item-other", "run-2", "done"), "*");
    await putJson(bucket, archiveKey(runKey("run-1"), MONTH), {
      schemaVersion: 1, id: "run-1", jobId: "job-1", trigger: "manual", mode: "incremental",
      status: "success", phase: "done", version: 1, startedAt: NOW, finishedAt: NOW + 1_000,
      errors: [], jobConfiguration: null, workerToken: null, workerUntil: 0, lockToken: null,
    }, "*");
    await putJson(bucket, archiveKey(statsKey("run-1", "st-1"), MONTH), { id: "st-1" }, "*");
    await putJson(bucket, deadLetterKey("dead-1"), {
      id: "dead-1", runId: "run-1", createdAt: NOW, replayRequestedAt: null, replayClaimUntil: 0, replayedAt: null,
    }, "*");
    await putJson(bucket, archiveKey(deadLetterKey("dead-1"), MONTH), {
      id: "dead-1", runId: "run-1", createdAt: NOW, replayRequestedAt: null, replayClaimUntil: 0, replayedAt: null,
    }, "*");
    await putJson(bucket, deadLetterKey("dead-2"), {
      id: "dead-2", runId: "run-2", createdAt: NOW, replayRequestedAt: null, replayClaimUntil: 0, replayedAt: null,
    }, "*");
    await putJson(bucket, deadLetterKey("dead-other"), {
      id: "dead-other", runId: null, createdAt: NOW, replayRequestedAt: null, replayClaimUntil: 0, replayedAt: null,
    }, "*");
    await store.saveSnapshot({
      jobId: "job-1", sourcePath: "docs/item-done.txt", targetPath: "backup/item-done.txt",
      version: "v1", size: 3, syncedAt: NOW,
    });

    assert.equal(await store.deleteRun("run-1"), "deleted");

    assert.equal(await bucket.head(runKey("run-1")), null);
    assert.equal(await bucket.head(archiveKey(runKey("run-1"), MONTH)), null);
    assert.deepEqual(await keysWithPrefix(bucket, ".folder/sync/runs/run-1/stats/"), []);
    assert.equal(await bucket.head(archiveKey(statsKey("run-1", "st-1"), MONTH)), null);
    assert.equal(await bucket.head(itemKey("run-1", "item-done")), null);
    assert.equal(await bucket.head(itemKey("run-1", "item-failed")), null);
    assert.equal(await bucket.head(itemKey("run-1", "item-pending")), null);
    assert.equal(await bucket.head(itemKey("run-1", "item-arch")), null);
    assert.equal(await bucket.head(archiveKey(itemKey("run-1", "item-arch"), MONTH)), null);
    assert.equal(await bucket.head(deadLetterKey("dead-1")), null);
    assert.equal(await bucket.head(archiveKey(deadLetterKey("dead-1"), MONTH)), null);

    assert.ok(await store.getJob("job-1"));
    assert.ok(await store.getJob("job-2"));
    assert.ok(await bucket.head(snapshotKey("job-1", "docs/item-done.txt")));
    assert.ok(await bucket.head(runKey("run-2")));
    assert.ok(await bucket.head(itemKey("run-2", "item-other")));
    assert.ok(await bucket.head(deadLetterKey("dead-2")));
    assert.ok(await bucket.head(deadLetterKey("dead-other")));
    assert.equal((await store.listRecentRuns(100)).some(row => row.id === "run-1"), false);
    assert.equal((await store.listItems("run-1")).length, 0);
    assert.equal(await store.getRun("run-1"), null);
  });

  it("rejects deleting queued and running runs and leaves their data intact", async () => {
    const bucket = new MemoryFolderBucket();
    const store = new R2SyncStore(bucket);
    await store.saveJob(job());
    await seedRun(bucket, run({ id: "run-running", status: "running", finishedAt: undefined }));
    await seedRun(bucket, run({ id: "run-queued", status: "queued", finishedAt: undefined }));
    await store.upsertItems([
      item("item-running", "run-running", "pending"),
      item("item-queued", "run-queued", "pending"),
    ]);

    for (const id of ["run-running", "run-queued"]) {
      assert.equal(await store.deleteRun(id), "active");
      assert.ok(await bucket.head(runKey(id)));
      assert.ok(await bucket.head(statsKey(id, "st-1")));
    }
    assert.ok(await bucket.head(itemKey("run-running", "item-running")));
    assert.ok(await bucket.head(itemKey("run-queued", "item-queued")));
    assert.equal(await store.deleteRun("missing"), "not-found");
  });

  it("clears every finished run, keeps active runs, and reports counts", async () => {
    const bucket = new MemoryFolderBucket();
    const store = new R2SyncStore(bucket);
    await store.saveJob(job());
    const finished = ["success", "failed", "error", "partial", "paused", "cancelled"] as const;
    for (const [index, status] of finished.entries()) {
      await seedRun(bucket, run({ id: `run-${status}`, status, startedAt: NOW + index }));
    }
    await seedRun(bucket, run({ id: "run-queued", status: "queued", finishedAt: undefined }));
    await seedRun(bucket, run({ id: "run-running", status: "running", finishedAt: undefined }));
    await store.upsertItems([
      item("item-finished", "run-success", "done"),
      item("item-active", "run-running", "pending"),
    ]);
    await putJson(bucket, archiveKey(runKey("run-failed"), MONTH), {
      schemaVersion: 1, id: "run-failed", jobId: "job-1", trigger: "manual", mode: "incremental",
      status: "failed", phase: "done", version: 1, startedAt: NOW, finishedAt: NOW + 1_000,
      errors: [], jobConfiguration: null, workerToken: null, workerUntil: 0, lockToken: null,
    }, "*");
    await putJson(bucket, deadLetterKey("dead-finished"), {
      id: "dead-finished", runId: "run-success", createdAt: NOW, replayRequestedAt: null, replayClaimUntil: 0, replayedAt: null,
    }, "*");
    await putJson(bucket, deadLetterKey("dead-active"), {
      id: "dead-active", runId: "run-running", createdAt: NOW, replayRequestedAt: null, replayClaimUntil: 0, replayedAt: null,
    }, "*");

    assert.deepEqual(await store.deleteFinishedRuns(), { deleted: 6, kept: 2 });

    const remaining = (await store.listRecentRuns(100)).map(row => row.id).sort();
    assert.deepEqual(remaining, ["run-queued", "run-running"]);
    assert.equal(await bucket.head(runKey("run-success")), null);
    assert.equal(await bucket.head(archiveKey(runKey("run-failed"), MONTH)), null);
    assert.equal(await bucket.head(itemKey("run-success", "item-finished")), null);
    assert.equal(await bucket.head(deadLetterKey("dead-finished")), null);
    assert.ok(await bucket.head(deadLetterKey("dead-active")));
    assert.ok(await bucket.head(itemKey("run-running", "item-active")));
    assert.ok(await bucket.head(statsKey("run-running", "st-1")));
    assert.ok(await store.getJob("job-1"));
    assert.deepEqual(await store.deleteFinishedRuns(), { deleted: 0, kept: 2 });
  });

  it("implements the same delete semantics in the memory store", async () => {
    const store = new MemorySyncStore();
    await store.saveJob(job());
    await store.saveRun(run({ id: "run-done", version: 0 }));
    await store.saveRun(run({ id: "run-running", status: "running", version: 0 }));
    await store.upsertItems([
      item("item-done", "run-done", "done"),
      item("item-running", "run-running", "pending"),
    ]);

    assert.equal(await store.deleteRun("missing"), "not-found");
    assert.equal(await store.deleteRun("run-running"), "active");
    assert.equal(await store.deleteRun("run-done"), "deleted");
    assert.equal(await store.getRun("run-done"), null);
    assert.equal((await store.listItems("run-done")).length, 0);
    assert.deepEqual(await store.deleteFinishedRuns(), { deleted: 0, kept: 1 });
    assert.equal((await store.listItems("run-running")).length, 1);
    await store.saveRun(run({ id: "run-failed", status: "failed", version: 0 }));
    assert.deepEqual(await store.deleteFinishedRuns(), { deleted: 1, kept: 1 });
  });
});

describe("manual file event deletion", () => {
  beforeEach(() => {
    setSyncStoreOverride(null);
  });

  it("deletes processed events with deliveries, idempotency pointers, and archive copies", async () => {
    await withBucket(async (bucket) => {
      const processed = event({ id: "evt-proc", idempotencyKey: "k-proc" });
      const archived = event({ id: "evt-arch", idempotencyKey: "k-arch", path: "docs/b.txt" });
      const failed = event({ id: "evt-fail", idempotencyKey: "k-fail", status: "failed", path: "docs/c.txt" });
      const pending = event({ id: "evt-pending", idempotencyKey: "k-pending", status: "pending", path: "docs/d.txt" });
      await seedEvent(bucket, processed, { deliveries: true });
      await seedEvent(bucket, archived, { deliveries: true });
      await putJson(bucket, archiveKey(eventKey(archived.id), MONTH), archived, "*");
      await putJson(bucket, archiveKey(deliveryKey(archived.id, "job-1"), MONTH), {
        eventId: archived.id, jobId: "job-1", runId: "run-1",
      }, "*");
      await seedEvent(bucket, failed, { deliveries: true });
      await seedEvent(bucket, pending);

      assert.equal(await deleteFileEvent("missing"), "not-found");
      assert.equal(await deleteFileEvent("evt-pending"), "pending");
      assert.ok(await bucket.head(eventKey("evt-pending")));
      assert.ok(await bucket.head(eventIdemKey("k-pending")));

      assert.equal(await deleteFileEvent(processed.id), "deleted");
      assert.equal(await bucket.head(eventKey(processed.id)), null);
      assert.deepEqual(await keysWithPrefix(bucket, `.folder/events/${processed.id}/`), []);
      assert.equal(await bucket.head(eventIdemKey("k-proc")), null);
      assert.ok(await bucket.head(eventKey(failed.id)));

      assert.equal(await deleteFileEvent(archived.id), "deleted");
      assert.equal(await bucket.head(eventKey(archived.id)), null);
      assert.equal(await bucket.head(archiveKey(eventKey(archived.id), MONTH)), null);
      assert.equal(await bucket.head(archiveKey(deliveryKey(archived.id, "job-1"), MONTH)), null);
      assert.equal(await bucket.head(eventIdemKey("k-arch")), null);
      assert.ok(await bucket.head(eventIdemKey("k-fail")));
      assert.equal((await listFileEvents()).some(row => row.id === processed.id || row.id === archived.id), false);
    });
  });

  it("clears processed and failed events while keeping pending ones", async () => {
    await withBucket(async (bucket) => {
      const processed = event({ id: "evt-proc", idempotencyKey: "k-proc" });
      const archived = event({ id: "evt-arch", idempotencyKey: "k-arch", path: "docs/b.txt" });
      const failed = event({ id: "evt-fail", idempotencyKey: "k-fail", status: "failed", path: "docs/c.txt" });
      const pending = event({ id: "evt-pending", idempotencyKey: "k-pending", status: "pending", path: "docs/d.txt" });
      await seedEvent(bucket, processed, { deliveries: true });
      await seedEvent(bucket, archived, { deliveries: true });
      await putJson(bucket, archiveKey(eventKey(archived.id), MONTH), archived, "*");
      await seedEvent(bucket, failed, { deliveries: true });
      await seedEvent(bucket, pending, { deliveries: true });

      assert.deepEqual(await clearFileEvents(), { deleted: 3, kept: 1 });

      assert.equal(await bucket.head(eventKey(processed.id)), null);
      assert.equal(await bucket.head(eventKey(archived.id)), null);
      assert.equal(await bucket.head(archiveKey(eventKey(archived.id), MONTH)), null);
      assert.equal(await bucket.head(eventKey(failed.id)), null);
      assert.equal(await bucket.head(eventIdemKey("k-proc")), null);
      assert.equal(await bucket.head(eventIdemKey("k-arch")), null);
      assert.equal(await bucket.head(eventIdemKey("k-fail")), null);
      assert.deepEqual(await keysWithPrefix(bucket, `.folder/events/${processed.id}/`), []);
      assert.ok(await bucket.head(eventKey(pending.id)));
      assert.ok(await bucket.head(eventIdemKey("k-pending")));
      assert.ok(await bucket.head(deliveryKey(pending.id, "job-1")));
      assert.deepEqual((await listFileEvents()).map(row => row.id), [pending.id]);
      assert.deepEqual(await clearFileEvents(), { deleted: 0, kept: 1 });
    });
  });

  it("deletes and clears events on the KV fallback path", async () => {
    const kv = new MemoryKv();
    setKvOverride(kv);
    try {
      await withoutBlob(async () => {
        const processed = await recordFileEvent({
          op: "put", source: "api", bucketName: "files", path: "docs/a.txt", version: "v1",
        });
        await markFileEventProcessed(processed.id);
        const failed = await recordFileEvent({
          op: "put", source: "api", bucketName: "files", path: "docs/b.txt", version: "v2",
        });
        await markFileEventFailed(failed.id, "failed");
        const pending = await recordFileEvent({
          op: "put", source: "api", bucketName: "files", path: "docs/c.txt", version: "v3",
        });

        assert.equal(await deleteFileEvent("missing"), "not-found");
        assert.equal(await deleteFileEvent(pending.id), "pending");
        assert.equal(await deleteFileEvent(processed.id), "deleted");
        assert.equal(await getJson(keys.fileEvent(processed.id)), null);
        assert.equal(await getJson(keys.fileEventIdem(processed.idempotencyKey)), null);
        assert.equal((await listFileEvents()).some(row => row.id === processed.id), false);
        assert.ok(await getJson(keys.fileEvent(failed.id)));
        assert.ok(await getJson(keys.fileEvent(pending.id)));

        assert.deepEqual(await clearFileEvents(), { deleted: 1, kept: 1 });
        assert.equal(await getJson(keys.fileEvent(failed.id)), null);
        assert.equal(await getJson(keys.fileEventIdem(failed.idempotencyKey)), null);
        assert.ok(await getJson(keys.fileEvent(pending.id)));
        assert.deepEqual(await getJson<string[]>(keys.fileEvents()), [pending.id]);
      });
    } finally {
      setKvOverride(null);
    }
  });
});

describe("transfer record API semantics", () => {
  beforeEach(() => {
    setSyncStoreOverride(null);
  });

  it("maps missing and active runs to 404 and 409 and rejects unavailable stores", async () => {
    const store = new MemorySyncStore();
    await store.saveJob(job());
    await store.saveRun(run({ id: "run-done", version: 0 }));
    await store.saveRun(run({ id: "run-running", status: "running", version: 0 }));
    setSyncStoreOverride(store);
    try {
      await assert.rejects(() => removeTransferRecord("missing"), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
      await assert.rejects(() => removeTransferRecord("run-running"), (error: unknown) => (error as { statusCode?: number }).statusCode === 409);
      assert.deepEqual(await removeTransferRecord("run-done"), { ok: true });
      assert.deepEqual(await clearTransferRecords(), { deleted: 0, kept: 1 });

      setSyncStoreOverride(null);
      await withoutBlob(async () => {
        await assert.rejects(() => removeTransferRecord("run-done"), (error: unknown) => (error as { statusCode?: number }).statusCode === 409);
        await assert.rejects(() => clearTransferRecords(), (error: unknown) => (error as { statusCode?: number }).statusCode === 409);
      });
    } finally {
      setSyncStoreOverride(null);
    }
  });

  it("maps missing and pending activity to 404 and 409", async () => {
    const kv = new MemoryKv();
    setKvOverride(kv);
    try {
      await withoutBlob(async () => {
        const processed = await recordFileEvent({
          op: "put", source: "api", bucketName: "files", path: "docs/a.txt", version: "v1",
        });
        await markFileEventProcessed(processed.id);
        const pending = await recordFileEvent({
          op: "put", source: "api", bucketName: "files", path: "docs/b.txt", version: "v2",
        });
        await assert.rejects(() => removeActivityRecord("missing"), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
        await assert.rejects(() => removeActivityRecord(pending.id), (error: unknown) => (error as { statusCode?: number }).statusCode === 409);
        assert.deepEqual(await removeActivityRecord(processed.id), { ok: true });
        assert.deepEqual(await clearActivityRecords(), { deleted: 0, kept: 1 });
        assert.equal(pending.id.length > 0, true);
      });
    } finally {
      setKvOverride(null);
    }
  });
});
