import { foldersWithinSource, nextSyncName, syncFolderLabel, targetChildPrefix } from "../../app/utils/sync-form";
import { createHash } from "node:crypto";
import { prepareSystemWrite, recoverVerifiedSystemWrites } from "../services/files";
import { eligibleReplayRun, requestDeadLetterReplay, saveDeadLetter } from "../sync/dead-letters";
import { recoverFileEventOutbox, withFileEventOutbox } from "./file-event-outbox";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";


(globalThis as any).createError = (opts: { status?: number; message?: string }) => {
  const err = new Error(opts.message || "error") as Error & { statusCode?: number };
  err.statusCode = opts.status;
  return err;
};

import { MemoryKv } from "../storage/memory";
import { setKvOverride, getJson, setJson, useStorageKv } from "../storage/kv";
import { MemoryDriver } from "../storage/drivers/memory";
import { OPENLIST_HEAD_FALLBACK_MAX_PAGES, OpenListDriver } from "../storage/drivers/openlist";
import type { StorageDriver } from "../storage/drivers/types";
import { setDriverOverride, clearDriverCache, S3Driver } from "../storage/drivers";
import { fileRepository } from "../repositories/file";
import { userRepository } from "../repositories/user";
import { bucketRepository } from "../repositories/bucket";
import { storageRepository } from "../repositories/storage";
import { keys } from "../storage/keys";
import { SCHEMA_VERSION, type SyncJob, type SyncRun } from "../storage/types";
import { fileEventDelivery, recordFileEvent, listPendingFileEvents } from "./file-events";
import {
  assertNoJobConflicts,
  isAuthError,
  isRetryableError,
  SYNC_BATCH_SIZE,
  SYNC_SCAN_PAGE,
  consumeFileEvents,
  finalizeRun,
  listSourcePage,
  previewMirrorDeletes,
  processItemBatch,
  runSchedulerTick,
  scanRunStep,
  sourceVersionOf,
  startSyncRun,
  targetPathForJob,
  validateStoredJob,
} from "../sync/engine";
import { createSyncJob, updateSyncJob } from "../services/sync-jobs";
import { getSchedulerState, runQueuedTick } from "../sync/scheduler";
import { listSyncSourceFolders } from "../sync/source-folders";
import { MemorySyncStore } from "../sync/store";
import { R2SyncStore } from "../sync/r2";
import { MemoryFolderBucket } from "../sync/r2-memory";
import { listAll, readJson } from "../sync/r2-bucket";
import type { OutboxDocument, WriteLogDocument } from "../sync/r2-layout";
import { setSyncStoreOverride } from "../sync/runtime";
import {
  setSyncQueueOverride,
  type SyncQueueMessage,
  type SyncQueueMessageLike,
} from "../sync/queue";
import { handleSyncMessage, handleSyncQueueBatch } from "../sync/dispatch";
import { parseJobBody, runSyncJob } from "./sync";
import { executeImmediateTransfer, immediateJournal } from "./immediate-transfer";
import { transferObject } from "./transfer";

const OWNER = "owner";

async function seedOwner() {
  await setJson(keys.owner(), OWNER);
  await userRepository.create({ id: OWNER, name: "Owner", createdAt: 1 });
  await bucketRepository.create({
    id: "bkt",
    name: "files",
    userId: OWNER,
    size: 0,
    count: 0,
    createdAt: 1,
    updatedAt: 1,
  });
}

async function addFile(
  driver: StorageDriver,
  id: string,
  path: string,
  bytes: Uint8Array,
  contentType = "application/octet-stream",
  parentId = "root"
) {
  await driver.put(path, bytes, { contentType });
  const now = Date.now();
  await fileRepository.create({
    id,
    name: path.split("/").pop() || path,
    contentType,
    type: "document",
    size: bytes.byteLength,
    path,
    count: 0,
    parentId,
    bucketName: "files",
    userId: OWNER,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
}

function job(overrides: Partial<SyncJob> = {}): SyncJob {
  const now = Date.now();
  return {
    schemaVersion: SCHEMA_VERSION,
    id: "job1",
    name: "Test",
    enabled: true,
    sourceStorageId: "primary",
    sourcePrefix: "",
    targetStorageId: "dest",
    targetPrefix: "backup",
    mode: "incremental",
    deletePolicy: "keep",
    conflict: "newer",
    includes: ["*"],
    excludes: ["*.tmp"],
    schedule: { kind: "manual" },
    eventTrigger: false,
    retries: 3,
    mirrorDeletes: false,
    deleteThreshold: 100,
    deleteSource: false,
    failedPaths: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

class FailingDriver extends MemoryDriver {
  failures: string[];
  calls = 0;

  constructor(id: string, failures: string[]) {
    super(id);
    this.failures = failures;
  }

  override async put(path: string, body: any, opts: any) {
    this.calls += 1;
    const failure = this.failures[0];
    if (failure) {
      this.failures = this.failures.slice(1);
      throw new Error(failure);
    }
    return super.put(path, body, opts);
  }
}

class LyingDriver extends MemoryDriver {
  override async head(path: string) {
    const meta = await super.head(path);
    return meta ? { ...meta, size: meta.size + 1 } : null;
  }
}

describe("P3 sync engine", () => {
  const kv = new MemoryKv();
  const primary = new MemoryDriver("primary");
  const dest = new MemoryDriver("dest");
  let store: MemorySyncStore;
  let queueMessages: { message: SyncQueueMessage; delaySeconds?: number }[] = [];

  before(async () => {
    setKvOverride(kv);
    clearDriverCache();
    setDriverOverride("primary", primary);
    setDriverOverride("dest", dest);
    store = new MemorySyncStore();
    setSyncStoreOverride(store);
    setSyncQueueOverride({
      async send(message, opts) {
        queueMessages.push({ message, delaySeconds: opts?.delaySeconds });
      },
    });
    await seedOwner();
    await storageRepository.create({
      schemaVersion: SCHEMA_VERSION,
      id: "dest",
      name: "Dest",
      type: "s3",
      mountPath: "dest",
      readOnly: false,
      enabled: true,
      config: {},
      secret: null,
      status: "ok",
      createdAt: 1,
      updatedAt: 1,
    });
    await addFile(primary, "f1", "files/docs/a.txt", new Uint8Array([1, 2, 3]), "text/plain");
    await addFile(primary, "f2", "files/docs/b.tmp", new Uint8Array([9]), "text/plain");
  });

  after(() => {
    setSyncStoreOverride(null);
    setSyncQueueOverride(null);
    setKvOverride(null);
    clearDriverCache();
  });

  it("syncs across drivers and records snapshots", async () => {
    const j = job({ id: "cross", sourcePrefix: "docs" });
    await store.saveJob(j);
    const result = await startSyncRun(j.id, "manual", { store, inline: true });
    assert.equal(result.skipped, false);
    if (result.skipped) return;
    assert.equal(result.run.status, "success");
    assert.ok(await dest.head("backup/docs/a.txt"));
    assert.equal(await dest.head("backup/a.txt"), null);
    assert.equal(await dest.head("backup/docs/b.tmp"), null);
    const snapshot = await store.getSnapshot(j.id, "docs/a.txt");
    assert.ok(snapshot);
    assert.equal(snapshot?.targetPath, "backup/docs/a.txt");
  });

  it("repairs a destination removed after a completed previous run", async () => {
    const j = job({ id: "repair", sourcePrefix: "docs", targetPrefix: "repair", conflict: "overwrite" });
    await store.saveJob(j);
    await startSyncRun(j.id, "manual", { store, inline: true });
    assert.ok(await dest.head("repair/docs/a.txt"));
    await dest.delete("repair/docs/a.txt");
    const result = await startSyncRun(j.id, "manual", { store, inline: true });
    assert.equal(result.skipped, false);
    if (!result.skipped) assert.equal(result.run.stats.copied, 1);
    assert.ok(await dest.head("repair/docs/a.txt"));
  });

  it("handles duplicate batch delivery idempotently", async () => {
    const j = job({ id: "dup", sourcePrefix: "docs", targetPrefix: "dup" });
    await store.saveJob(j);
    const started = await startSyncRun(j.id, "manual", { store, inline: true });
    assert.equal(started.skipped, false);
    if (started.skipped) return;
    const items = await store.listItems(started.run.id);
    const ids = items.map((item) => item.id);
    const beforeStats = (await store.getRun(started.run.id))?.stats.copied;
    await processItemBatch(store, started.run.id, [...ids, ...ids]);
    const after = await store.getRun(started.run.id);
    assert.equal(after?.stats.copied, beforeStats);
    assert.ok(await dest.head("dup/docs/a.txt"));
  });

  it("retries 429 with backoff and then succeeds", async () => {
    const flaky = new FailingDriver("flaky", ["429 Too Many Requests"]);
    setDriverOverride("flaky", flaky);
    const j = job({
      id: "retry",
      sourcePrefix: "docs",
      targetStorageId: "flaky",
      targetPrefix: "retry",
      retries: 2,
    });
    await store.saveJob(j);
    const started = await startSyncRun(j.id, "manual", { store, inline: true });
    assert.equal(started.skipped, false);
    if (started.skipped) return;
    const items = await store.listItems(started.run.id, "pending");
    const failedItem = items.find((item) => item.attempts === 1);
    assert.ok(failedItem, "item should have been retried");
    assert.ok((failedItem?.nextAttemptAt ?? 0) > Date.now());
    await processItemBatch(store, started.run.id, items.map((item) => item.id), failedItem!.nextAttemptAt!);
    await finalizeRun(store, started.run.id);
    assert.ok(await flaky.head("retry/docs/a.txt"));
    assert.equal((await store.getItem(failedItem!.id))?.status, "done");
  });

  for (const failedOperation of ["put", "head"]) {
    it(`retries an OpenList transfer ${failedOperation} 5xx and isolates the failed file`, async () => {
      const storageId = `transfer-5xx-${failedOperation}`;
      const token = "test-openlist-token";
      const signedUrl = "https://8.8.8.8/opaque-download-signature";
      const paths = new Set<string>();
      let attempts = 0;
      const upstreamError = () => Response.json({
        code: 500,
        message: `Internal server error\n${token} ${signedUrl}`,
        data: { private: "raw-response-body" },
      });
      const driver = new OpenListDriver(storageId, { endpoint: "https://1.1.1.1", token },
        async (input) => {
          assert.ok(input instanceof Request);
          switch (new URL(input.url).pathname) {
            case "/api/fs/put": {
              const path = decodeURIComponent(input.headers.get("File-Path")!);
              if (path === "/out/docs/a.txt") {
                attempts++;
                if (failedOperation === "put") return upstreamError();
              }
              paths.add(path);
              return Response.json({ code: 200 });
            }
            case "/api/fs/get": {
              const { path } = await input.json();
              if (!paths.has(path)) return Response.json({ code: 404 });
              if (path === "/out/docs/a.txt" && failedOperation === "head") return upstreamError();
              return Response.json({ code: 200, data: { size: 1, is_dir: false } });
            }
            case "/api/fs/list":
              return upstreamError();
            default:
              assert.fail(`Unexpected request ${input.url}`);
          }
        });
      setDriverOverride(storageId, driver);
      const task = job({ id: storageId, sourcePrefix: "docs", targetStorageId: storageId,
        targetPrefix: "out", excludes: [], retries: 1 });
      await store.saveJob(task);
      const started = await startSyncRun(task.id, "manual", { store, inline: false });
      if (started.skipped) assert.fail("Expected a run");
      const runId = started.run.id;
      const now = started.run.startedAt;
      await scanRunStep(store, runId, now);
      const items = await store.listItems(runId, "pending");
      const bad = items.find(item => item.sourcePath === "docs/a.txt");
      const good = items.find(item => item.sourcePath === "docs/b.tmp");
      assert.ok(bad && good);

      await processItemBatch(store, runId, [bad.id, good.id], now);
      const retry = await store.getItem(bad.id);
      assert.equal(retry?.status, "pending");
      assert.equal(retry?.attempts, 1);
      assert.equal(retry?.nextAttemptAt, now + 15_000);
      assert.equal((await store.getItem(good.id))?.status, "done");
      assert.equal((await store.getRun(runId))?.status, "running");

      await processItemBatch(store, runId, [bad.id], now + 15_000);
      const failed = await store.getItem(bad.id);
      const run = await store.getRun(runId);
      const reason = "OpenList could not complete the request: Internal server error [redacted] [redacted URL]";
      assert.equal(attempts, 2);
      assert.equal(failed?.status, "failed");
      assert.equal(failed?.nextAttemptAt, null);
      assert.equal(failed?.error, `docs/a.txt: ${reason}`);
      assert.equal(run?.status, "partial");
      assert.equal(run?.stats.copied, 1);
      assert.equal(run?.stats.failed, 1);
      assert.deepEqual(run?.errors, [{ path: "docs/a.txt", message: reason }]);
    });
  }

  it("pauses on expired credentials instead of hammering", async () => {
    const denied = new FailingDriver("denied", ["401 Unauthorized"]);
    setDriverOverride("denied", denied);
    const j = job({
      id: "auth",
      sourcePrefix: "docs",
      targetStorageId: "denied",
      targetPrefix: "auth",
    });
    await store.saveJob(j);
    const started = await startSyncRun(j.id, "manual", { store, inline: true });
    assert.equal(started.skipped, false);
    if (started.skipped) return;
    const run = await store.getRun(started.run.id);
    assert.equal(run?.status, "paused");
    const saved = await store.getJob(j.id);
    assert.match(saved?.pausedReason || "", /Authentication failed/i);
    assert.equal(denied.calls, 1);
  });

  it("pauses after the in-flight file and retries the remaining Chinese file", async () => {
    await addFile(primary, "checkpoint-cn", "files/checkpoint/中文.txt", new Uint8Array([5]));
    await addFile(primary, "checkpoint-en", "files/checkpoint/a.txt", new Uint8Array([1, 2]));
    const task = job({ id: "stop-checkpoint", sourcePrefix: "checkpoint", targetStorageId: "checkpoint-dest", targetPrefix: "out" });
    await store.saveJob(task);
    let activeRunId = "";
    let requestPause = true;
    class CheckpointDriver extends MemoryDriver {
      override async put(...args: Parameters<MemoryDriver["put"]>) {
        if (requestPause) {
          requestPause = false;
          assert.equal((await store.getRun(activeRunId))?.currentPath, "checkpoint/a.txt");
          assert.equal(await store.requestStop(activeRunId, "pause"), true);
        }
        return super.put(...args);
      }
    }
    const target = new CheckpointDriver("checkpoint-dest");
    setDriverOverride("checkpoint-dest", target);
    const started = await startSyncRun(task.id, "manual", { store, inline: false });
    if (started.skipped) assert.fail("Expected a run");
    activeRunId = started.run.id;
    await scanRunStep(store, activeRunId);
    const ids = (await store.listItems(activeRunId)).map(item => item.id);
    // Duplicate deliveries can happen while the first worker is still writing.
    const message = { type: "batch", runId: activeRunId, itemIds: ids };
    const deliveries = await Promise.all([1, 2].map(() => handleSyncQueueBatch({
      messages: [{ body: message, ack() {}, retry() {} }],
    })));
    assert.equal(deliveries.reduce((total, result) => total + result.retried, 0), 1);
    const paused = await store.getRun(activeRunId);
    assert.equal(paused?.status, "paused");
    assert.equal(paused?.currentPath, undefined);
    assert.equal(paused?.stats.copied, 1);
    assert.equal(await target.head("out/checkpoint/中文.txt"), null);

    const retried = await startSyncRun(task.id, "manual", { store, inline: true, retry: true });
    if (retried.skipped) assert.fail("Expected a retry");
    assert.equal(retried.run.status, "success");
    assert.equal(retried.run.stats.copied, 1);
    assert.ok(await target.head("out/checkpoint/中文.txt"));
  });

  it("surfaces queued destination failure and expired credentials, then retries safely", async () => {
    const failures = [
      { status: "failed", message: "503 target unavailable" },
      { status: "paused", message: "401 credentials expired" },
    ];
    for (const failure of failures) {
      const storageId = `queued-${failure.status}`;
      const driver = new FailingDriver(storageId, [failure.message]);
      setDriverOverride(storageId, driver);
      const task = job({ id: storageId, sourcePrefix: "docs", targetStorageId: storageId, targetPrefix: "out", retries: 0 });
      await store.saveJob(task);
      const started = await startSyncRun(task.id, "manual", { store, inline: false });
      if (started.skipped) assert.fail("Expected a run");
      const runId = started.run.id;
      await handleSyncMessage({ type: "scan", runId });
      const ids = (await store.listItems(runId, "pending")).map(item => item.id);
      assert.equal(ids.length, 1);
      const message = { type: "batch" as const, runId, itemIds: ids };
      await handleSyncMessage(message);
      await handleSyncMessage(message);
      const failed = await store.getRun(runId);
      assert.equal(failed?.status, failure.status);
      assert.ok(failed?.errors.some(error => error.message.includes(failure.message)));
      assert.equal(driver.calls, 1);
      assert.ok(await primary.head("files/docs/a.txt"));

      const retry = await startSyncRun(task.id, "manual", { store, inline: true, retry: true });
      if (retry.skipped) assert.fail("Expected a retry");
      assert.equal(retry.run.status, "success");
      assert.ok(await driver.head("out/docs/a.txt"));
    }
  });

  it("exposes a live API move in the transfer center and cancels it without enqueuing sync work", async () => {
    Object.assign(globalThis, {
      defineEventHandler: (handler: unknown) => handler,
      readBody: async (event: { body: unknown }) => event.body,
      getRouterParam: (event: { id: string }) => event.id,
    });
    const { default: postTransfer } = await import("../api/transfer.post");
    const { default: getTransfers } = await import("../api/transfers/index.get");
    const { default: postStop } = await import("../api/transfers/[id].post");
    const sourcePath = "docs/a.txt";
    const targetPath = "live/中文.txt";
    let runId = "";
    class CancellingDriver extends MemoryDriver {
      override async put(...args: Parameters<MemoryDriver["put"]>) {
        const runs = await getTransfers({} as any);
        const live = runs.find(run => run.trigger === "immediate" && run.currentPath === sourcePath);
        assert.equal(live?.status, "running");
        assert.equal(live?.canStop, true);
        runId = live!.id;
        assert.deepEqual(await postStop({ id: runId, body: { operation: "cancel" } } as any), { ok: true });
        return super.put(...args);
      }
    }
    const target = new CancellingDriver("dest");
    setDriverOverride("dest", target);
    const queueLength = queueMessages.length;
    try {
      await assert.rejects(postTransfer({
        body: { fromPath: sourcePath, toPath: targetPath, toStorageId: "dest", action: "move" },
      } as any), { statusCode: 409, message: "Transfer cancelled" });
      const stopped = (await getTransfers({} as any)).find(run => run.id === runId);
      assert.equal(stopped?.status, "cancelled");
      assert.equal(stopped?.canStop, false);
      assert.equal(stopped?.stats.bytes, 3);
      assert.equal(queueMessages.length, queueLength);
      assert.ok(await primary.head(`files/${sourcePath}`));
      assert.ok(await target.head(targetPath));
    } finally {
      setDriverOverride("dest", dest);
    }
  });

  it("cancels a queued scan before it writes, even after redelivery", async () => {
    const target = new MemoryDriver("cancel-dest");
    setDriverOverride("cancel-dest", target);
    const task = job({ id: "cancel-checkpoint", sourcePrefix: "docs", targetStorageId: "cancel-dest", targetPrefix: "out" });
    await store.saveJob(task);
    const started = await startSyncRun(task.id, "manual", { store, inline: false });
    if (started.skipped) assert.fail("Expected a run");
    assert.ok(await store.requestStop(started.run.id, "cancel"));
    const scan = { type: "scan" as const, runId: started.run.id };
    await handleSyncMessage(scan);
    await handleSyncMessage(scan);
    assert.equal(await target.head("out/docs/a.txt"), null);
    assert.equal((await store.getRun(started.run.id))?.status, "cancelled");
  });

  it("does not propagate deletions by default", async () => {
    await dest.put("keep/extra.bin", new Uint8Array([5]), { contentType: "text/plain" });
    const j = job({ id: "keep", sourcePrefix: "docs", targetPrefix: "keep", deletePolicy: "keep" });
    await store.saveJob(j);
    await startSyncRun(j.id, "manual", { store, inline: true });
    assert.ok(await dest.head("keep/extra.bin"));
  });

  it("guards mirror deletes behind the threshold", async () => {
    const mirror = new MemoryDriver("mirror");
    setDriverOverride("mirror", mirror);
    await mirror.put("guard/extra1.bin", new Uint8Array([1]), {});
    await mirror.put("guard/extra2.bin", new Uint8Array([2]), {});
    const j = job({
      id: "mirror-guard",
      sourcePrefix: "docs",
      targetStorageId: "mirror",
      targetPrefix: "guard",
      deletePolicy: "mirror",
      mirrorDeletes: true,
      deleteThreshold: 1,
    });
    for (const name of ["extra1.bin", "extra2.bin"]) {
      await store.saveSnapshot({ jobId: j.id, sourcePath: `docs/${name}`, targetPath: `guard/${name}`, version: "old", size: 1, syncedAt: 1 });
    }
    await store.saveJob(j);
    const started = await startSyncRun(j.id, "manual", { store, inline: true });
    assert.equal(started.skipped, false);
    if (started.skipped) return;
    assert.ok(await mirror.head("guard/extra1.bin"));
    assert.ok(await mirror.head("guard/extra2.bin"));
    const run = await store.getRun(started.run.id);
    assert.equal(run?.status, "blocked");
    assert.ok(run?.errors.some((err) => /threshold/i.test(err.message)));
    assert.equal(run?.stats.deleted, 0);
  });

  it("protects unmanaged target objects and blocks an incomplete preview", async () => {
    const mirror = new MemoryDriver("mirror2");
    setDriverOverride("mirror2", mirror);
    await mirror.put("ok/extra.bin", new Uint8Array([1]), {});
    const j = job({
      id: "mirror-ok",
      sourcePrefix: "docs",
      targetStorageId: "mirror2",
      targetPrefix: "ok",
      deletePolicy: "mirror",
      mirrorDeletes: true,
      deleteThreshold: 10,
    });
    await store.saveJob(j);
    const preview = await previewMirrorDeletes(j.id, store);
    assert.equal(preview.allowed, false);
    assert.deepEqual(preview.candidates, []);
    await startSyncRun(j.id, "manual", { store, inline: true });
    assert.ok(await mirror.head("ok/extra.bin"));
  });

  it("uses conditional trash only for versions managed by this job", async () => {
    const target = new MemoryDriver("conditional-trash");
    const trashCalls: string[] = [];
    setDriverOverride("conditional-trash", Object.assign(target, {
      async trashIfVersion(path: string, etag: string) {
        if ((await target.head(path))?.etag !== etag) return false;
        trashCalls.push(path);
        await target.delete(path);
        return true;
      },
    }));
    const j = job({
      id: "trash-managed", sourcePrefix: "docs", targetStorageId: "conditional-trash",
      targetPrefix: "managed", deletePolicy: "trash", mirrorDeletes: true,
    });
    await store.saveJob(j);
    await target.put("managed/removed.txt", new Uint8Array([5]), {});
    await target.put("managed/unmanaged.txt", new Uint8Array([6]), {});
    const oldTarget = await target.head("managed/removed.txt");
    if (!oldTarget) throw new Error("Missing test target");
    await store.saveSnapshot({
      jobId: j.id, sourcePath: "docs/removed.txt", targetPath: oldTarget.path,
      version: "historic", targetVersion: sourceVersionOf(oldTarget), size: oldTarget.size, syncedAt: 1,
    });
    const result = await startSyncRun(j.id, "manual", { store, inline: true });
    assert.equal(result.skipped, false);
    assert.deepEqual(trashCalls, ["managed/removed.txt"]);
    assert.ok(await target.head("managed/unmanaged.txt"));
    assert.equal(await store.getSnapshot(j.id, "docs/removed.txt"), null);
  });

  it("blocks System background trash and preserves the managed target", async () => {
    const source = new MemoryDriver("system-trash-source");
    setDriverOverride("system-trash-source", source);
    await source.put("incoming/current.txt", new Uint8Array([1]), {});
    await addFile(primary, "system-trash-existing", "files/trash-target/removed.txt", new Uint8Array([2]));
    const retained = await primary.head("files/trash-target/removed.txt");
    assert.ok(retained);
    const task = job({
      id: "system-trash-guard", sourceStorageId: "system-trash-source", targetStorageId: "primary",
      sourcePrefix: "incoming", targetPrefix: "trash-target", deletePolicy: "trash", mirrorDeletes: true,
    });
    await store.saveJob(task);
    await store.saveSnapshot({
      jobId: task.id, sourcePath: "incoming/removed.txt", targetPath: "trash-target/removed.txt",
      version: "old", targetVersion: sourceVersionOf(retained), size: 1, syncedAt: 1,
    });
    const result = await startSyncRun(task.id, "manual", { store, inline: true });
    assert.ok(!result.skipped);
    assert.equal(result.run.status, "blocked");
    assert.equal(result.run.stats.deleted, 0);
    assert.deepEqual(await primary.head(retained.path), retained);
    assert.ok(await fileRepository.getByPath("files", retained.path));
  });

  it("indexes System transfers and retains sources without conditional deletion", async () => {
    const source = new MemoryDriver("source");
    setDriverOverride("source", source);
    const storeRec = {
      schemaVersion: SCHEMA_VERSION,
      id: "source",
      name: "Source",
      type: "s3" as const,
      mountPath: "source",
      readOnly: false,
      enabled: true,
      config: {},
      secret: null,
      status: "ok" as const,
      createdAt: 1,
      updatedAt: 1,
    };
    await storageRepository.create(storeRec);
    await source.put("incoming/file.txt", new Uint8Array([7, 7]), {});

    const keep = job({
      id: "transfer-keep",
      sourceStorageId: "source",
      targetStorageId: "primary",
      sourcePrefix: "incoming",
      targetPrefix: "imported-keep",
      mode: "transfer",
      deleteSource: false,
    });
    await store.saveJob(keep);
    const imported = await startSyncRun(keep.id, "manual", { store, inline: true });
    assert.equal(imported.skipped, false);
    if (!imported.skipped) assert.equal(imported.run.status, "success", JSON.stringify(imported.run.errors));
    assert.ok(await source.head("incoming/file.txt"));
    assert.ok(await primary.head("files/imported-keep/incoming/file.txt"));
    assert.ok(await fileRepository.getByPath("files", "files/imported-keep/incoming/file.txt"));

    const move = job({
      id: "transfer-move",
      sourceStorageId: "source",
      targetStorageId: "primary",
      sourcePrefix: "incoming",
      targetPrefix: "imported-move",
      mode: "transfer",
      deleteSource: true,
    });
    await store.saveJob(move);
    await startSyncRun(move.id, "manual", { store, inline: true });
    assert.ok(await source.head("incoming/file.txt"));
    assert.ok(await primary.head("files/imported-move/incoming/file.txt"));
  });

  it("keeps the source when the transfer target fails verification", async () => {
    const source = new MemoryDriver("source2");
    const liar = new LyingDriver("liar");
    setDriverOverride("source2", source);
    setDriverOverride("liar", liar);
    await storageRepository.create({
      schemaVersion: SCHEMA_VERSION,
      id: "source2",
      name: "Source2",
      type: "s3",
      mountPath: "source2",
      readOnly: false,
      enabled: true,
      config: {},
      secret: null,
      status: "ok",
      createdAt: 1,
      updatedAt: 1,
    });
    await source.put("move/file.bin", new Uint8Array([1, 2]), {});
    const j = job({
      id: "transfer-unverified",
      sourceStorageId: "source2",
      targetStorageId: "liar",
      sourcePrefix: "move",
      targetPrefix: "moved",
      mode: "transfer",
      deleteSource: true,
    });
    await store.saveJob(j);
    await startSyncRun(j.id, "manual", { store, inline: true });
    assert.ok(await source.head("move/file.bin"));
  });

  it("resumes from persisted checkpoints without re-copying", async () => {
    const j = job({ id: "resume", sourcePrefix: "docs", targetPrefix: "resume" });
    await store.saveJob(j);
    const started = await startSyncRun(j.id, "manual", { store, inline: true });
    assert.equal(started.skipped, false);
    if (started.skipped) return;
    const items = await store.listItems(started.run.id);
    // Simulate a worker restart: the run row and item checkpoints are durable.
    const persisted = await store.getRun(started.run.id);
    assert.equal(persisted?.status, "success");
    assert.ok((await store.listSnapshots(j.id)).length >= 1);
    await processItemBatch(store, started.run.id, items.map((item) => item.id));
    const stats = (await store.getRun(started.run.id))?.stats;
    assert.equal(stats?.copied, 1);
  });

  it("debounces repeated file events and starts one run", async () => {
    const j = job({
      id: "events",
      sourcePrefix: "watched",
      targetPrefix: "watched-out",
      eventTrigger: true,
    });
    await store.saveJob(j);
    await setJson(keys.fileEvents(), []);
    for (const version of ["v1", "v2", "v3"]) {
      await recordFileEvent({
        op: "put",
        source: "web:api",
        bucketName: "files",
        path: "files/watched/a.txt",
        version,
      });
    }
    const result = await consumeFileEvents(store, Date.now() + 20_000);
    assert.equal(result.merged, 2);
    assert.equal(result.started.length, 1);
    assert.equal((await store.listRuns(j.id)).length, 1);
    assert.equal((await listPendingFileEvents()).length, 0);
  });

  it("does not schedule a tick when no jobs are enabled", async () => {
    const empty = new MemorySyncStore();
    queueMessages = [];
    await runSchedulerTick({ store: empty, now: Date.now() });
    assert.equal(queueMessages.filter((m) => m.message.type === "tick").length, 0);
  });

  it("keeps job ids and paths in the sync store", async () => {
    const local = new MemorySyncStore();
    const saved = await local.saveJob(job({
      id: "legacy-1",
      name: "Legacy",
      sourcePrefix: "old/docs",
      targetPrefix: "old-backup",
      deletePolicy: "mirror",
      mirrorDeletes: true,
    }));
    const loaded = await local.getJob("legacy-1");
    assert.equal(loaded?.id, saved.id);
    assert.equal(loaded?.sourcePrefix, "old/docs");
    assert.equal(loaded?.targetPrefix, "old-backup");
    assert.equal((await local.listJobs()).filter(item => item.id === "legacy-1").length, 1);
  });

  it("executes through queued scan/batch messages and tolerates redelivery", async () => {
    const qdest = new MemoryDriver("qdest");
    setDriverOverride("qdest", qdest);
    const j = job({ id: "queued", sourcePrefix: "docs", targetStorageId: "qdest", targetPrefix: "q" });
    await store.saveJob(j);
    queueMessages = [];
    const started = await startSyncRun(j.id, "manual", { store, inline: false });
    assert.equal(started.skipped, false);
    if (started.skipped) return;
    // Redeliver the scan message once to simulate at-least-once delivery.
    queueMessages.push({ ...queueMessages[0]! });
    for (let i = 0; i < 20 && queueMessages.length; i++) {
      const next = queueMessages.shift()!;
      await handleSyncMessage(next.message);
    }
    assert.ok(await qdest.head("q/docs/a.txt"));
    const run = await store.getRun(started.run.id);
    assert.equal(run?.status, "success");
    assert.equal(run?.stats.copied, 1);
  });

  it("rejects malformed or impossible cron schedules at save time", () => {
    for (const [expr, tz] of [["0 24 * * *", "UTC"], ["0 0 * * *", "Mars/Olympus"], ["0 0 31 2 *", "UTC"]]) {
      assert.throws(() => parseJobBody({ targetStorageId: "dest", schedule: { kind: "cron", expr, tz } }),
        { statusCode: 400 });
    }
  });

  it("pauses a previously stored invalid cron instead of starting it", async () => {
    const task = job({ id: "invalid-legacy-cron", schedule: { kind: "cron", expr: "0 0 * * *", tz: "invalid" },
      nextRunAt: 1 });
    await store.saveJob(task);
    const result = await startSyncRun(task.id, "schedule", { store });
    assert.equal(result.skipped, true);
    assert.match((await store.getJob(task.id))?.pausedReason ?? "", /Invalid cron/);
    assert.equal((await store.listRuns(task.id)).length, 0);
  });

  it("resumes a primary scan after earlier entries disappear", async () => {
    const prefix = "keyset";
    const names = Array.from({ length: SYNC_SCAN_PAGE + 2 }, (_, index) => String(index).padStart(2, "0"));
    for (const name of names) {
      await addFile(primary, `keyset-${name}`, `files/${prefix}/${name}`, new Uint8Array([1]));
    }
    const task = job({ sourcePrefix: prefix });
    const first = await listSourcePage(task, undefined);
    const removed = (await fileRepository.getByPath("files", "files/keyset/00"))!;
    await fileRepository.update({ ...removed, deletedAt: Date.now() }, removed);
    const rest = await listSourcePage(task, first.nextCursor);
    assert.deepEqual(rest.items.map(item => item.path), names.slice(SYNC_SCAN_PAGE).map(name => `keyset/${name}`));
    const legacy = await listSourcePage(task, String(SYNC_SCAN_PAGE));
    assert.equal(legacy.items[0]?.path, "keyset/13");
  });

  it("leaves a transfer pending if its snapshot write fails and completes it on retry", async (t) => {
    const task = job({
      id: "snapshot-order", sourcePrefix: "docs/a.txt", targetPrefix: "snapshot-order",
      conflict: "overwrite", retries: 1,
    });
    await store.saveJob(task);
    const started = await startSyncRun(task.id, "manual", { store, inline: false });
    if (started.skipped) assert.fail("Expected a run");
    await scanRunStep(store, started.run.id);
    const [item] = await store.listItems(started.run.id);
    const original = store.saveSnapshot.bind(store);
    let firstWrite = true;
    t.mock.method(store, "saveSnapshot", async (snapshot) => {
      assert.equal((await store.getItem(item.id, item.runId))?.status, "pending");
      if (firstWrite) {
        firstWrite = false;
        throw Object.assign(new Error("Snapshot unavailable"), { statusCode: 503 });
      }
      await original(snapshot);
    });
    await processItemBatch(store, item.runId, [item.id]);
    const pending = await store.getItem(item.id, item.runId);
    assert.equal(pending?.status, "pending");
    assert.ok(pending?.nextAttemptAt);
    assert.equal(await store.getSnapshot(task.id, item.sourcePath), null);
    await processItemBatch(store, item.runId, [item.id], pending.nextAttemptAt);
    assert.equal((await store.getItem(item.id, item.runId))?.status, "done");
    assert.ok(await store.getSnapshot(task.id, item.sourcePath));
  });

  it("isolates a poisoned destination head and finishes the run as partial", async () => {
    const names = Array.from({ length: SYNC_SCAN_PAGE + 1 }, (_, index) => `p${String(index).padStart(2, "0")}.txt`);
    const poison = "p06.txt";
    for (const [index, name] of names.entries()) {
      await addFile(primary, `poison-${name}`, `files/poison/${name}`, new Uint8Array([index + 1]));
    }
    const heads: string[] = [];
    class PoisonDriver extends MemoryDriver {
      override async head(path: string) {
        heads.push(path);
        if (path.endsWith(`/${poison}`)) {
          throw Object.assign(new Error("OpenList could not complete the request: Internal server error"), { statusCode: 502 });
        }
        return super.head(path);
      }
    }
    const target = new PoisonDriver("poison-dest");
    setDriverOverride("poison-dest", target);
    const task = job({
      id: "poison-scan",
      sourcePrefix: "poison",
      targetStorageId: "poison-dest",
      targetPrefix: "out",
      excludes: [],
    });
    await store.saveJob(task);
    const started = await startSyncRun(task.id, "manual", { store, inline: false });
    if (started.skipped) assert.fail("Expected a run");
    assert.equal(await scanRunStep(store, started.run.id), true);
    const scanned = await store.getRun(started.run.id);
    assert.equal(scanned?.status, "running");
    assert.equal(scanned?.cursor, "sync-path:poison/p11.txt");
    assert.equal(scanned?.stats.failed, 1);
    assert.equal(scanned?.stats.scanned, SYNC_SCAN_PAGE);
    assert.ok(scanned?.errors.some((error) => error.path === `poison/${poison}` && /Internal server error/.test(error.message)));
    const firstPage = await store.listItems(started.run.id);
    assert.deepEqual(firstPage.map((item) => [item.sourcePath, item.status]), [
      ...names.slice(0, 6).map((name) => [`poison/${name}`, "pending"]),
      [`poison/${poison}`, "failed"],
      ...names.slice(7, SYNC_SCAN_PAGE).map((name) => [`poison/${name}`, "pending"]),
    ]);
    assert.equal(firstPage.find((item) => item.sourcePath === `poison/${poison}`)?.error, "OpenList could not complete the request: Internal server error");
    assert.ok(heads.includes("out/poison/p05.txt") && heads.includes("out/poison/p06.txt") && heads.includes("out/poison/p07.txt"));
    assert.equal(heads.includes("out/poison/p12.txt"), false);

    let run = scanned;
    for (let step = 0; step < 40 && run && (run.status === "running" || run.status === "queued"); step++) {
      if (run.phase === "scan") await scanRunStep(store, run.id);
      else {
        const pendingIds = (await store.listItems(run.id, "pending")).map((item) => item.id);
        if (pendingIds.length === 0) await finalizeRun(store, run.id);
        else await processItemBatch(store, run.id, pendingIds.slice(0, SYNC_BATCH_SIZE));
      }
      run = await store.getRun(started.run.id);
    }
    assert.equal(run?.status, "partial");
    assert.equal(run?.stats.failed, 1);
    assert.equal(run?.stats.copied, SYNC_SCAN_PAGE);
    assert.equal(run?.stats.scanned, names.length);
    assert.equal((await store.getItem(firstPage.find((item) => item.status === "failed")!.id))?.status, "failed");
    assert.ok(await target.head("out/poison/p00.txt"));
    assert.ok(await target.head("out/poison/p12.txt"));
  });

  it("still pauses the scan when a destination head is an auth error", async () => {
    await addFile(primary, "auth-head-a", "files/authhead/a.txt", new Uint8Array([1]));
    await addFile(primary, "auth-head-b", "files/authhead/b.txt", new Uint8Array([2]));
    class AuthHeadDriver extends MemoryDriver {
      override async head(path: string) {
        if (path.endsWith("/b.txt")) throw new Error("401 Unauthorized");
        return super.head(path);
      }
    }
    setDriverOverride("auth-head-dest", new AuthHeadDriver("auth-head-dest"));
    const task = job({
      id: "auth-head",
      sourcePrefix: "authhead",
      targetStorageId: "auth-head-dest",
      targetPrefix: "out",
      excludes: [],
    });
    await store.saveJob(task);
    const started = await startSyncRun(task.id, "manual", { store, inline: false });
    if (started.skipped) assert.fail("Expected a run");
    assert.equal(await scanRunStep(store, started.run.id), false);
    const run = await store.getRun(started.run.id);
    assert.equal(run?.status, "paused");
    assert.equal(run?.cursor, undefined);
    const items = await store.listItems(started.run.id);
    assert.deepEqual(items.map((item) => [item.sourcePath, item.status]), [["authhead/a.txt", "pending"]]);
    assert.match((await store.getJob(task.id))?.pausedReason || "", /Authentication failed/);
  });

  it("does not grow run.errors past the cap when a scan head fails", async () => {
    await addFile(primary, "cap-a", "files/headcap/a.txt", new Uint8Array([1]));
    await addFile(primary, "cap-b", "files/headcap/b.txt", new Uint8Array([2]));
    class CapDriver extends MemoryDriver {
      override async head() {
        throw new Error("503 target unavailable");
      }
    }
    setDriverOverride("cap-dest", new CapDriver("cap-dest"));
    const task = job({
      id: "head-cap",
      sourcePrefix: "headcap",
      targetStorageId: "cap-dest",
      targetPrefix: "out",
      excludes: [],
    });
    await store.saveJob(task);
    const started = await startSyncRun(task.id, "manual", { store, inline: false });
    if (started.skipped) assert.fail("Expected a run");
    const seeded = await store.getRun(started.run.id);
    assert.ok(seeded);
    seeded.errors = Array.from({ length: 50 }, (_, index) => ({ path: `old-${index}`, message: "old" }));
    await store.saveRun(seeded);
    assert.equal(await scanRunStep(store, started.run.id), false);
    const run = await store.getRun(started.run.id);
    assert.equal(run?.errors.length, 50);
    assert.ok(run?.errors.every((error) => error.message === "old"));
    assert.equal(run?.stats.failed, 2);
    const items = await store.listItems(started.run.id);
    assert.deepEqual(items.map((item) => item.status), ["failed", "failed"]);
    assert.equal(items[0]?.error, "503 target unavailable");
  });

  it("rejects self-loops and reverse-write job conflicts", () => {
    assert.equal(parseJobBody({ sourceStorageId: "dest", targetStorageId: "primary" }).targetStorageId, "primary");
    assert.throws(() => parseJobBody({ sourceStorageId: "dest", targetStorageId: "dest" }));
    assert.throws(() =>
      parseJobBody({ targetStorageId: "dest", deletePolicy: "mirror", mirrorDeletes: false })
    );
    const base = job({ id: "a", sourceStorageId: "s1", targetStorageId: "s2", sourcePrefix: "x", targetPrefix: "y" });
    const clash = job({ id: "b", sourceStorageId: "s1", targetStorageId: "s2", targetPrefix: "y" });
    assert.throws(() => assertNoJobConflicts(base, [clash]));
    const reverse = job({ id: "c", sourceStorageId: "s2", targetStorageId: "s1", sourcePrefix: "y", targetPrefix: "x" });
    assert.throws(() => assertNoJobConflicts(base, [reverse]));
    const next = job({ id: "d", sourceStorageId: "s2", targetStorageId: "s3", sourcePrefix: "y", targetPrefix: "z" });
    const last = job({ id: "e", sourceStorageId: "s3", targetStorageId: "s1", sourcePrefix: "z", targetPrefix: "x" });
    assert.throws(() => assertNoJobConflicts(base, [next, last]));
    const alias = job({ ...last, targetStorageId: "alias" });
    const aliases = new Map([
      ["s1", { identity: "shared-bucket", prefix: "root" }],
      ["alias", { identity: "shared-bucket", prefix: "root" }],
    ]);
    assert.throws(() => assertNoJobConflicts(base, [next, alias], aliases));
    aliases.set("alias", { identity: "shared-bucket", prefix: "other-root" });
    assert.doesNotThrow(() => assertNoJobConflicts(base, [next, alias], aliases));
  });
});

describe("Immediate transfer journal", () => {
  const path = "文档.txt";
  const target = "archive/文档.txt";

  it("records the active file and completes a copy with verified bytes", async () => {
    const store = new MemorySyncStore();
    const src = new MemoryDriver("source");
    const dst = new MemoryDriver("target");
    await src.put(path, new Uint8Array([1, 2, 3]), {});
    const response = await executeImmediateTransfer(immediateJournal(store), {
      mode: "copy", sourcePath: path, targetPath: target,
    }, async (id, copied) => {
      const [run] = await store.listRecentRuns(1);
      assert.equal(run?.id, id);
      assert.equal(run?.status, "running");
      assert.equal(run?.currentPath, path);
      assert.equal(run?.stats.scanned, 1);
      assert.equal((await store.listItems(id))[0]?.status, "pending");
      const result = await transferObject(src, dst, path, target);
      await copied(result.bytes);
      return { result };
    });
    const run = await store.getRun(response.transferId);
    assert.equal(run?.status, "success");
    assert.equal(run?.stats.copied, 1);
    assert.equal(run?.stats.bytes, 3);
    assert.equal((await store.getItem(response.transferId))?.status, "done");
    assert.ok(await src.head(path));
  });

  it("cancels a move after verification and keeps both copies", async () => {
    const store = new MemorySyncStore();
    const src = new MemoryDriver("source");
    const dst = new MemoryDriver("target");
    await src.put(path, new Uint8Array([1]), {});
    const response = await executeImmediateTransfer(immediateJournal(store), {
      mode: "move", sourcePath: path, targetPath: target,
    }, async (id, copied) => {
      assert.equal(await store.requestStop(id, "pause"), false);
      const result = await transferObject(src, dst, path, target);
      await copied(result.bytes);
      assert.equal(await store.requestStop(id, "cancel"), true);
      return { result, removeSource: () => src.delete(path) };
    });
    assert.equal(response.cancelled, true);
    assert.equal(response.sourceDeleted, false);
    assert.equal((await store.getRun(response.transferId))?.status, "cancelled");
    assert.ok(await src.head(path));
    assert.ok(await dst.head(target));
  });

  it("records destination verification failure without attempting source deletion", async () => {
    const store = new MemorySyncStore();
    const src = new MemoryDriver("source");
    const dst = new LyingDriver("target");
    await src.put(path, new Uint8Array([1]), {});
    await assert.rejects(executeImmediateTransfer(immediateJournal(store), {
      mode: "move", sourcePath: path, targetPath: target,
    }, async (_id, copied) => {
      const result = await transferObject(src, dst, path, target);
      await copied(result.bytes);
      return { result, removeSource: () => src.delete(path) };
    }), /size mismatch/);
    const [run] = await store.listRecentRuns(1);
    assert.equal(run?.status, "failed");
    assert.equal(run?.stats.failed, 1);
    assert.match(run?.errors[0]?.message || "", /size mismatch/);
    assert.equal((await store.getItem(run!.id))?.status, "failed");
    assert.ok(await src.head(path));
  });

  it("stops accepting cancellation after committing a verified move", async () => {
    const store = new MemorySyncStore();
    const src = new MemoryDriver("source");
    const dst = new MemoryDriver("target");
    await src.put(path, new Uint8Array([1]), {});
    const response = await executeImmediateTransfer(immediateJournal(store), {
      mode: "move", sourcePath: path, targetPath: target,
    }, async (id, copied) => {
      const result = await transferObject(src, dst, path, target);
      await copied(result.bytes);
      return {
        result,
        async removeSource() {
          assert.equal(await store.requestStop(id, "cancel"), false);
          await src.delete(path);
        },
      };
    });
    assert.equal(response.sourceDeleted, true);
    assert.equal((await store.getRun(response.transferId))?.stats.deleted, 1);
    assert.equal(await src.head(path), null);
    assert.ok(await dst.head(target));
  });
});

async function roundTwoBucket() {
  const bucket = new MemoryFolderBucket();
  const runtime = globalThis as { __env__?: Record<string, unknown> };
  const old = runtime.__env__;
  runtime.__env__ = { ...old, BLOB: bucket };
  setKvOverride(new MemoryKv());
  return {
    bucket,
    store: new R2SyncStore(bucket),
    close() {
      setKvOverride(null);
      setSyncStoreOverride(null);
      setSyncQueueOverride(null);
      setDriverOverride("primary", null);
      runtime.__env__ = old;
    },
  };
}

describe("Round 2 recovery", () => {
  it("starts one scheduler chain on job creation and restarts it on re-enable", async (t) => {
    const { bucket, store, close } = await roundTwoBucket();
    t.after(close);
    const messages: { message: SyncQueueMessage; delay?: number }[] = [];
    setSyncQueueOverride({ async send(message, opts) { messages.push({ message, delay: opts?.delaySeconds }); } });
    setDriverOverride("primary", new MemoryDriver("primary"));
    setDriverOverride("scheduler-dest", new MemoryDriver("scheduler-dest"));
    t.after(() => setDriverOverride("scheduler-dest", null));
    await seedOwner();
    await storageRepository.create({
      schemaVersion: SCHEMA_VERSION, id: "scheduler-dest", name: "Scheduled destination", type: "s3",
      mountPath: "scheduler-dest", readOnly: false, config: {}, secret: null, status: "ok", createdAt: 1, updatedAt: 1,
    });
    const saved = await createSyncJob({ name: "Scheduled", targetStorageId: "scheduler-dest",
      schedule: { kind: "interval", everyMinutes: 5 } });
    assert.equal(messages.length, 1);
    const first = messages[0].message;
    assert.equal(first.type, "tick");
    if (first.type !== "tick" || !first.token) assert.fail("Expected scheduler token");
    const writes = t.mock.method(useStorageKv(), "set");
    await updateSyncJob(saved.id, { enabled: false });
    await runQueuedTick(store, first.token, async () => {});
    assert.equal((await getSchedulerState()).nextAt, 0);
    await updateSyncJob(saved.id, { enabled: true });
    assert.equal(messages.length, 2);
    const second = messages[1].message;
    if (second.type !== "tick" || !second.token) assert.fail("Expected scheduler token");
    const work = t.mock.fn(async () => { throw new Error("mock tick failure"); });
    await runQueuedTick(store, second.token, work);
    await runQueuedTick(store, second.token, work);
    assert.equal(work.mock.callCount(), 1);
    assert.equal(messages[2].delay, 600);
    assert.equal((await getSchedulerState()).failures, 1);
    const third = messages[2].message;
    if (third.type !== "tick" || !third.token) assert.fail("Expected retry token");
    await runQueuedTick(store, third.token, work);
    assert.equal(messages[3].delay, 1200);
    assert.equal(writes.mock.callCount(), 0);
    assert.ok(await bucket.head(".folder/sync/scheduler.json"));
  });

  it("releases a scheduler reservation when publishing fails", async (t) => {
    const { store, close } = await roundTwoBucket();
    t.after(close);
    await store.saveJob(job());
    const { ensureSchedulerTick } = await import("../sync/scheduler");
    const send = t.mock.fn(async () => {});
    setSyncQueueOverride({ async send() { throw new Error("mock queue unavailable"); } });
    await assert.rejects(ensureSchedulerTick(store), /mock queue unavailable/);
    setSyncQueueOverride({ send });
    await Promise.all([ensureSchedulerTick(store), ensureSchedulerTick(store)]);
    assert.equal(send.mock.callCount(), 1);
  });

  it("retains the old System bytes and resumes verification after an interrupted overwrite", async () => {
    const { bucket, close } = await roundTwoBucket();
    const path = "files/recover.txt";
    const primary = new MemoryDriver();
    setDriverOverride("primary", primary);
    try {
      await seedOwner();
      await addFile(primary, "old-file", path, new Uint8Array([1]));
      const write = await prepareSystemWrite({ id: "overwrite", bucketName: "files", path, userId: OWNER, source: "sync" });
      const incoming = new Uint8Array([2, 3]);
      const target = await write.put(incoming, { size: 2 });
      const digest = createHash("sha256").update(incoming).digest("hex");
      const get = primary.get.bind(primary);
      primary.get = async () => { throw new Error("Interrupted after object write"); };
      await assert.rejects(write.commit(target, digest), /Interrupted/);
      primary.get = get;
      const objects = await listAll(bucket, ".folder/write-log/");
      const key = objects[0]?.key;
      assert.ok(key);
      const row = await readJson<WriteLogDocument>(bucket, key);
      assert.equal(row?.value.stage, "object_written");
      assert.equal((await fileRepository.get("old-file"))?.size, 1);
      const backup = await primary.get(JSON.parse(row!.value.payload).backup);
      assert.ok(backup);
      assert.deepEqual(new Uint8Array(await new Response(backup.body).arrayBuffer()), new Uint8Array([1]));
      await bucket.put(key, JSON.stringify({ ...row!.value, updatedAt: 0 }));
      await recoverVerifiedSystemWrites();
      assert.equal((await readJson<WriteLogDocument>(bucket, key))?.value.stage, "completed");
      assert.equal((await fileRepository.get("old-file"))?.size, 2);
      assert.equal((await listPendingFileEvents()).length, 1);
    } finally {
      close();
    }
  });

  it("replays a web or DAV event after publication fails after the KV commit", async () => {
    const { bucket, close } = await roundTwoBucket();
    try {
      await seedOwner();
      const primary = new MemoryDriver();
      bucket.failNext(key => /^\.folder\/events\/[^/]+\.json$/.test(key));
      await withFileEventOutbox("dav:/dav", () => addFile(primary, "outbox-file", "files/event.txt", new Uint8Array([1])));
      assert.ok(await fileRepository.getByPath("files", "files/event.txt"));
      const objects = await listAll(bucket, ".folder/outbox/");
      const key = objects[0]?.key;
      assert.ok(key);
      const row = await readJson<OutboxDocument>(bucket, key);
      assert.equal(row?.value.committed, 1);
      assert.equal((await listPendingFileEvents()).length, 0);
      await bucket.put(key, JSON.stringify({ ...row!.value, retryAt: 0 }));
      await recoverFileEventOutbox();
      await recoverFileEventOutbox();
      const events = await listPendingFileEvents();
      assert.equal(events.length, 1);
      assert.equal(events[0]?.source, "dav:/dav");
      assert.equal((await listAll(bucket, ".folder/outbox/")).length, 0);
    } finally {
      close();
    }
  });

  it("rolls back duplicate acceptance, fences stale state writes, and validates DLQ replay", async () => {
    const { store, close } = await roundTwoBucket();
    try {
      const currentJob = job({ id: "fenced" });
      await store.saveJob(currentJob);
      const event = await recordFileEvent({ op: "put", source: "web", bucketName: "files", path: "a.txt", version: 1 });
      const now = Date.now();
      const run = {
        schemaVersion: SCHEMA_VERSION, id: "accepted", jobId: currentJob.id,
        trigger: "event" as const, mode: "incremental" as const, status: "running" as const,
        phase: "scan" as const, startedAt: now,
        stats: { scanned: 0, copied: 0, skipped: 0, deleted: 0, failed: 0, bytes: 0 }, errors: [],
      };
      assert.equal(await store.acceptEventRun(event.id, run), true);
      assert.equal(await store.acceptEventRun(event.id, { ...run, id: "duplicate" }), false);
      assert.equal(await store.getRun("duplicate"), null);
      assert.equal(await store.tryClaimRun(run.id, "old", now - 1000, now - 500), true);
      await assert.rejects(store.withLease(run.id, "old").saveRun({ ...run, phase: "transfer" }));
      assert.equal(await store.tryClaimRun(run.id, "new", now, now + 60_000), true);
      await assert.rejects(store.withLease(run.id, "old").setCurrentPath(run.id, "stale"));
      await store.withLease(run.id, "new").saveRun({ ...run, phase: "transfer" });
      assert.equal((await store.getRun(run.id))?.phase, "transfer");
      const dead = (id: string) => saveDeadLetter({ id, body: { type: "scan", runId: run.id }, ack() {}, retry() {} });
      await dead("dead");
      await dead("dead");
      const sent: SyncQueueMessage[] = [];
      setSyncQueueOverride({ async send(message) { sent.push(message); } });
      await Promise.all([requestDeadLetterReplay("dead"), requestDeadLetterReplay("dead")]);
      assert.equal(await requestDeadLetterReplay("dead"), "sent");
      assert.deepEqual(sent, [{ type: "scan", runId: run.id, replayId: "dead" }]);
      assert.equal((await eligibleReplayRun("dead"))?.run_id, run.id);
      await saveDeadLetter({
        id: "batch-dead", attempts: 5, body: { type: "batch", runId: run.id, itemIds: ["one", "two"] },
        ack() {}, retry() {},
      }, "folder-sync-dlq");
      assert.equal(await requestDeadLetterReplay("batch-dead"), "sent");
      assert.deepEqual(sent.at(-1), { type: "batch", runId: run.id, itemIds: ["one", "two"], replayId: "batch-dead" });
      await saveDeadLetter({ id: "event-dead", body: { type: "event", reason: "outbox" }, ack() {}, retry() {} });
      assert.equal(await requestDeadLetterReplay("event-dead"), "sent");
      assert.deepEqual(sent.at(-1), { type: "event", reason: "outbox" });
      await saveDeadLetter({ id: "tick-dead", body: { type: "tick", token: "scheduler-token" }, ack() {}, retry() {} });
      assert.equal(await requestDeadLetterReplay("tick-dead"), "sent");
      assert.deepEqual(sent.at(-1), { type: "tick", token: "scheduler-token" });
      await dead("stale");
      await store.saveJob({ ...currentJob, targetPrefix: "changed" });
      assert.equal(await eligibleReplayRun("dead") ?? null, null);
      assert.equal(await requestDeadLetterReplay("stale"), "conflict");
    } finally {
      close();
    }
  });
});

describe("Sync run guards", () => {
  const emptyRun = (jobId: string, id: string): SyncRun => ({
    schemaVersion: SCHEMA_VERSION,
    id,
    jobId,
    trigger: "manual",
    mode: "incremental",
    status: "running",
    phase: "scan",
    startedAt: 1,
    stats: { scanned: 0, copied: 0, skipped: 0, deleted: 0, failed: 0, bytes: 0 },
    errors: [],
  });

  it("validates the locked job once and returns the persisted queued-run response", async (t) => {
    const { bucket, store, close } = await roundTwoBucket();
    try {
      await seedOwner();
      const task = job({ sourcePrefix: "files/.folder" });
      await store.saveJob(task);
      const lock = store.tryLockJob.bind(store);
      t.mock.method(store, "tryLockJob", async (...args: Parameters<typeof store.tryLockJob>) => {
        const acquired = await lock(...args);
        await store.saveJob({ ...task, sourcePrefix: "docs" });
        return acquired;
      });
      const sent: SyncQueueMessage[] = [];
      setSyncQueueOverride({ async send(message) { sent.push(message); } });
      const getJob = t.mock.method(store, "getJob");
      const listJobs = t.mock.method(store, "listJobs");
      const getRun = t.mock.method(store, "getRun");
      const putKv = t.mock.method(useStorageKv(), "set");
      const result = await startSyncRun(task.id, "manual", { store });
      if (result.skipped) assert.fail("Expected the locked job to start");
      assert.equal(getJob.mock.callCount(), 2);
      assert.equal(listJobs.mock.callCount(), 1);
      assert.equal(getRun.mock.callCount(), 0);
      assert.equal(putKv.mock.callCount(), 0);
      assert.deepEqual(result.run, await store.getRun(result.run.id));
      assert.equal(result.run.version, 1);
      assert.equal(result.job.sourcePrefix, "docs");
      assert.equal(result.job.lastRunAt, result.run.startedAt);
      assert.deepEqual(sent, [{ type: "scan", runId: result.run.id }]);
      assert.equal((await listAll(bucket, ".folder/sync/runs/")).length, 1);
    } finally {
      close();
    }
  });

  it("rejects reserved prefixes without provisioning an owner or bucket", async () => {
    const { store, close } = await roundTwoBucket();
    try {
      const kv = useStorageKv() as MemoryKv;
      const task = job({ sourcePrefix: "files/.folder" });
      await assert.rejects(() => validateStoredJob(task), /不能同步内部路径/);
      assert.deepEqual(await kv.keys(), []);
      await store.saveJob(task);
      await assert.rejects(() => startSyncRun(task.id, "manual", { store }), /不能同步内部路径/);
      const now = Date.now();
      assert.equal(await store.tryLockJob(task.id, now + 5_000, now), true);
    } finally {
      close();
    }
  });

  it("rejects a conflicting job written during lock acquisition", async (t) => {
    const { store, close } = await roundTwoBucket();
    try {
      const task = job();
      await store.saveJob(task);
      const lock = store.tryLockJob.bind(store);
      t.mock.method(store, "tryLockJob", async (...args: Parameters<typeof store.tryLockJob>) => {
        const acquired = await lock(...args);
        await store.saveJob({ ...task, id: "conflicting-job" });
        return acquired;
      });
      await assert.rejects(() => startSyncRun(task.id, "manual", { store }), { statusCode: 409 });
      assert.deepEqual(await store.listRuns(task.id), []);
    } finally {
      close();
    }
  });

  it("refuses a duplicate manual trigger while the same job has an active run", async () => {
    const { store, close } = await roundTwoBucket();
    try {
      const j = job({ id: "duplicate-trigger" });
      await store.saveJob(j);
      const first = await startSyncRun(j.id, "manual", { store, inline: false, now: 1000 });
      if (first.skipped) assert.fail("Expected the first run to start");
      await store.unlockJob(j.id);
      const second = await startSyncRun(j.id, "manual", { store, inline: false, now: 2000 });
      assert.equal(second.skipped, true);
      if (second.skipped) {
        assert.equal(second.reason, "running");
        assert.equal((second as { run?: SyncRun }).run?.id, first.run.id);
      }
      const backend = await runSyncJob(j, "manual", 3000);
      assert.equal(backend.skipped, true);
      if (backend.skipped) assert.equal(backend.reason, "running");
      assert.equal((await store.listRuns(j.id)).length, 1);
      assert.equal((await store.getActiveRun(j.id))?.id, first.run.id);
    } finally {
      close();
    }
  });

  it("rejects a stale status write so an older worker cannot overwrite a newer state", async () => {
    const { store, close } = await roundTwoBucket();
    try {
      const inserted = await store.saveRun(emptyRun("versioned-job", "versioned-run"));
      const current = await store.getRun(inserted.id);
      const stale = await store.getRun(inserted.id);
      assert.ok(current && stale);
      current.status = "success";
      current.phase = "done";
      await store.saveRun(current);
      stale.status = "failed";
      await assert.rejects(store.saveRun(stale), /changed concurrently/);
      const latest = await store.getRun(inserted.id);
      assert.equal(latest?.status, "success");
      assert.equal(latest?.version, current.version);
    } finally {
      close();
    }
  });

  it("applies concurrent counter increments atomically without read-modify-write loss", async () => {
    const { store, close } = await roundTwoBucket();
    try {
      const inserted = await store.saveRun(emptyRun("counter-job", "counter-run"));
      await Promise.all([
        ...Array.from({ length: 40 }, () => store.incrementRunStats(inserted.id, { copied: 1, bytes: 2 })),
        ...Array.from({ length: 15 }, () => store.incrementRunStats(inserted.id, { skipped: 1 })),
      ]);
      const counted = await store.getRun(inserted.id);
      assert.equal(counted?.stats.copied, 40);
      assert.equal(counted?.stats.bytes, 80);
      assert.equal(counted?.stats.skipped, 15);
      await store.saveRun({
        ...counted!,
        stats: { ...counted!.stats, copied: 0, bytes: 0, skipped: 0 },
      });
      const after = await store.getRun(inserted.id);
      assert.equal(after?.stats.copied, 40);
      assert.equal(after?.stats.bytes, 80);
      assert.equal(after?.stats.skipped, 15);
    } finally {
      close();
    }
  });
});

describe("R2 sync state round trip", () => {
  it("round-trips jobs, locks, items, snapshots, leases and event idempotency", async () => {
    const { store, bucket, close } = await roundTwoBucket();
    setKvOverride(new MemoryKv());
    try {
      const writes = Array.from({ length: 100 }, (_, index) => ({
        op: "put" as const, source: "web", bucketName: "files", path: `file-${index}.txt`, version: 1,
      }));
      const legacy = await recordFileEvent({
        op: "put", source: "web", bucketName: "files", path: "legacy.txt", version: 1,
      });
      await Promise.all([...writes, ...writes].map(input => recordFileEvent(input)));
      assert.equal((await listPendingFileEvents()).length, 101);
      assert.equal(await fileEventDelivery(legacy.id, "busy-job"), false);
      await fileEventDelivery(legacy.id, "idle-job", "accepted-run");
      assert.equal(await fileEventDelivery(legacy.id, "idle-job"), true);
      assert.equal(await fileEventDelivery(legacy.id, "busy-job"), false);

      const j = job({ id: "r2-job", nextRunAt: 1000, schedule: { kind: "interval", everyMinutes: 60 } });
      await store.saveJob(j);
      const loaded = await store.getJob("r2-job");
      assert.equal(loaded?.id, "r2-job");
      assert.deepEqual(loaded?.includes, ["*"]);
      assert.equal((await store.listDueJobs(2000)).length, 1);
      assert.equal(await store.tryLockJob("r2-job", 5000, 3000), true);
      assert.equal(await store.tryLockJob("r2-job", 6000, 3000), false);
      assert.equal((await store.listJobs()).length, 1);

      const run = {
        schemaVersion: SCHEMA_VERSION,
        id: "r2-run",
        jobId: "r2-job",
        trigger: "manual" as const,
        mode: "incremental" as const,
        status: "running" as const,
        phase: "scan" as const,
        startedAt: 1,
        leaseUntil: 2,
        stats: { scanned: 1, copied: 0, skipped: 0, deleted: 0, failed: 0, bytes: 0 },
        errors: [],
      };
      await store.saveRun(run);
      assert.equal((await store.getRun("r2-run"))?.status, "running");

      const item = {
        id: "r2-item",
        runId: "r2-run",
        jobId: "r2-job",
        sourcePath: "a/b.txt",
        targetPath: "b/b.txt",
        op: "put" as const,
        status: "pending" as const,
        size: 3,
        sourceVersion: "v1",
        attempts: 0,
        createdAt: 1,
        updatedAt: 1,
      };
      await store.upsertItems([item]);
      await store.updateItem({ ...item, status: "done", updatedAt: 2 });
      await store.upsertItems([{ ...item, targetPath: "changed", updatedAt: 3 }]);
      const stored = await store.getItem("r2-item");
      assert.equal(stored?.status, "done");
      assert.equal(stored?.targetPath, "b/b.txt");

      await store.saveSnapshot({
        jobId: "r2-job",
        sourcePath: "a/b.txt",
        targetPath: "b/b.txt",
        version: "v1",
        size: 3,
        syncedAt: 4,
      });
      assert.equal((await store.getSnapshot("r2-job", "a/b.txt"))?.version, "v1");
      assert.equal((await store.listRuns("r2-job")).length, 1);
      const [existingRun] = await store.listRecentRuns(1);
      assert.ok(existingRun);
      assert.equal(await store.tryClaimRun(existingRun.id, "worker1", 10, 100), true);
      assert.equal(await store.tryClaimRun(existingRun.id, "worker2", 11, 100), false);
      await store.releaseRun(existingRun.id, "worker2");
      assert.equal(await store.tryClaimRun(existingRun.id, "worker2", 12, 100), false);
      await store.releaseRun(existingRun.id, "worker1");
      assert.equal(await store.tryClaimRun(existingRun.id, "worker2", 13, 100), true);
      await store.setCurrentPath(existingRun.id, "a/中文.txt");
      assert.ok(await store.requestStop(existingRun.id, "cancel"));
      await store.saveRun(existingRun);
      assert.equal((await store.getRun(existingRun.id))?.stopRequested, "cancel");
      assert.equal((await store.getRun(existingRun.id))?.currentPath, "a/中文.txt");

      const immediateRun = {
        ...existingRun, id: "immediate", jobId: "immediate", trigger: "immediate" as const,
        mode: "move" as const, phase: "transfer" as const,
      };
      await store.saveRun(immediateRun);
      assert.equal((await store.getRun("immediate"))?.mode, "move");
      assert.equal(await store.requestStop("immediate", "pause"), false);
      assert.equal(await store.requestStop("immediate", "cancel"), true);
      assert.equal(await store.beginImmediateCompletion("immediate"), false);
      await store.saveRun({ ...immediateRun, id: "uncancelled" });
      assert.equal(await store.beginImmediateCompletion("uncancelled"), true);
      assert.equal(await store.requestStop("uncancelled", "cancel"), false);
      assert.equal((await store.getJob("r2-job"))?.id, j.id);
      assert.equal((await store.getSnapshot("r2-job", "a/b.txt"))?.version, "v1");
      assert.equal((await store.getItem(item.id))?.targetPath, "b/b.txt");
      assert.ok((await listAll(bucket, ".folder/")).length > 0);
    } finally {
      close();
    }
  });
});

describe("sync subrequest budget", () => {
  it("keeps an OpenList scan and transfer below the Free plan fetch cap", () => {
    assert.ok(SYNC_SCAN_PAGE + 2 + 2 < 50, "destination heads, source head/list, and two logins");
    // Every destination head and the source prefix head may add parent-list pages.
    const scanWithFallback = SYNC_SCAN_PAGE * (1 + OPENLIST_HEAD_FALLBACK_MAX_PAGES)
      + (1 + OPENLIST_HEAD_FALLBACK_MAX_PAGES) + 1 + 2;
    assert.ok(scanWithFallback < 50, `poisoned OpenList scan uses ${scanWithFallback} fetches`);
    const transferWithoutFallback = SYNC_BATCH_SIZE * (2 + 1 + 1 + 2 + 2 * 5) + 2;
    assert.ok(transferWithoutFallback < 50,
      "source get, put, destination head/get, both download redirect limits, and two logins");
    assert.ok(transferWithoutFallback + SYNC_BATCH_SIZE * OPENLIST_HEAD_FALLBACK_MAX_PAGES < 50,
      "transfer heads may also list the parent directory");
  });

  it("retries subrequest exhaustion and keeps response authentication errors terminal", () => {
    for (const elapsedMs of [401, 403]) {
      const message = `Could not reach the OpenList instance (fs/get after ${elapsedMs}ms): Error: Too many subrequests by single Worker invocation`;
      assert.equal(isAuthError(message), false);
      assert.equal(isRetryableError(message), true);
    }
    assert.equal(isRetryableError("OpenList could not complete the request: Internal server error"), true);
    assert.equal(isRetryableError("OpenList could not complete the request", 502), true);
    assert.equal(isRetryableError("403 Forbidden: Too many subrequests"), false);
  });
});

describe("P3 queue consumer", () => {
  it("acks successful messages and retries failures", async () => {
    const acks: string[] = [];
    const retries: string[] = [];
    const message = (id: string, body: unknown): SyncQueueMessageLike => ({
      id,
      attempts: 0,
      body,
      ack: () => acks.push(id),
      retry: () => retries.push(id),
    });
    const result = await handleSyncQueueBatch({
      messages: [message("bad", { type: "unknown" })],
    });
    assert.equal(result.retried, 1);
    assert.deepEqual(retries, ["bad"]);
    assert.deepEqual(acks, []);
  });
});

describe("sync folder selection", () => {
  it("normalizes relative paths and rejects invalid, duplicate, and overlapping folders", () => {
    const targetStorageId = "dest";
    const parsed = parseJobBody({ targetStorageId, sourceFolders: ["photos/", "文档/报告"] });
    assert.deepEqual(parsed.sourceFolders, ["photos", "文档/报告"]);
    const selected = job({ ...parsed });
    assert.deepEqual(parseJobBody({ name: "Renamed" }, selected).sourceFolders, selected.sourceFolders);
    assert.deepEqual(parseJobBody({ sourceFolders: [] }, selected).sourceFolders, []);
    assert.deepEqual(parseJobBody({ name: "Old job" }, job()).sourceFolders, []);
    for (const sourceFolders of [
      null, "docs", [42], ["/etc"], ["C:/docs"], ["\\server\\docs"], ["https://example.com"],
      [""], ["a//b"], ["a//"], ["a/../b"], ["a/./b"], ["a/%2e%2e"], [".trash/sub"],
      ["a", "a/"], ["a/b", "a"], Array.from({ length: 51 }, (_, index) => String(index)),
    ]) {
      assert.throws(() => parseJobBody({ targetStorageId, sourceFolders }), { statusCode: 400 });
    }
    assert.throws(() => parseJobBody({ targetStorageId, sourcePrefix: "photos", sourceFolders: ["other"] }), { statusCode: 400 });
    assert.throws(() => parseJobBody({ sourceStorageId: "other" }, selected), { statusCode: 400 });
  });

  async function addFolder(path: string, parentId = "root") {
    return fileRepository.create({
      id: path, path: `files/${path}`, parentId,
      name: path.split("/").pop()!, type: "folder", size: 0, count: 0,
      contentType: "", userId: OWNER, bucketName: "files", createdAt: 1, updatedAt: 1, deletedAt: null,
    });
  }

  async function fixture(t: import("node:test").TestContext) {
    const kv = new MemoryKv();
    setKvOverride(kv);
    await seedOwner();
    const store = new MemorySyncStore();
    const primary = new MemoryDriver("primary");
    const trashCalls: string[] = [];
    const dest = Object.assign(new MemoryDriver("dest"), {
      async trashIfVersion(path: string, etag: string) {
        if ((await dest.head(path))?.etag !== etag) return false;
        trashCalls.push(path);
        await dest.delete(path);
        return true;
      },
    });
    setDriverOverride("primary", primary);
    setDriverOverride("dest", dest);
    t.after(() => {
      clearDriverCache();
      setDriverOverride("primary", null);
      setDriverOverride("dest", null);
      setKvOverride(null);
    });
    const data = new Uint8Array([42]);
    for (const path of ["a", "b", "outside"]) await addFolder(path);
    await addFolder("a/sub", "a");
    await addFile(primary, "a-file", "files/a/sub/keep.txt", data, "text/plain", "a/sub");
    await addFile(primary, "b-file", "files/b/keep.txt", data, "text/plain", "b");
    await addFile(primary, "o-file", "files/outside/keep.txt", data, "text/plain", "outside");

    async function run(task: SyncJob) {
      await store.saveJob(task);
      const result = await startSyncRun(task.id, "manual", { store, inline: true });
      assert.ok(!result.skipped);
      return result.run;
    }
    async function snapshot(task: SyncJob, sourcePath: string, targetPath: string) {
      await dest.put(targetPath, data, {});
      const target = await dest.head(targetPath);
      assert.ok(target);
      await store.saveSnapshot({
        jobId: task.id, sourcePath, targetPath, version: "historic",
        targetVersion: sourceVersionOf(target), size: target.size, syncedAt: 1,
      });
    }
    return { kv, store, primary, dest, trashCalls, run, snapshot };
  }

  it("browses System without KV writes and preserves the same paths for old, single, and multi-folder jobs", async (t) => {
    const { kv, dest, store, run } = await fixture(t);
    const before = structuredClone(kv.store);
    assert.deepEqual((await listSyncSourceFolders("primary", "")).folders, ["a", "b", "outside"]);
    assert.deepEqual((await listSyncSourceFolders("primary", "a")).folders, ["a/sub"]);
    assert.deepEqual(kv.store, before);

    const legacy = await run(job({ id: "legacy", targetPrefix: "all" }));
    assert.equal(legacy.stats.copied, 3);
    const single = await run(job({ id: "single", sourceFolders: ["a"], targetPrefix: "one" }));
    assert.equal(single.stats.scanned, 1);
    assert.deepEqual((await store.listItems(single.id)).map(item => item.targetPath), ["one/a/sub/keep.txt"]);
    assert.ok(await dest.head("all/a/sub/keep.txt"));
    assert.deepEqual(await dest.head("one/b/keep.txt"), null);

    const multiple = await run(job({ id: "multi", sourceFolders: ["a", "b"], targetPrefix: "many" }));
    assert.equal(multiple.stats.copied, 2);
    assert.deepEqual((await store.listItems(multiple.id)).map(item => item.targetPath), [
      "many/a/sub/keep.txt", "many/b/keep.txt",
    ]);
    assert.deepEqual(await dest.head("many/outside/keep.txt"), null);

    const prefix = await run(job({ id: "prefix", sourcePrefix: "a", sourceFolders: ["a/sub"], targetPrefix: "prefix" }));
    assert.deepEqual((await store.listItems(prefix.id)).map(item => item.targetPath), ["prefix/sub/keep.txt"]);
  });

  it("maps sources to targets keeping the synced folder name exactly once", () => {
    const map = (overrides: Partial<SyncJob>, sourcePath: string) =>
      targetPathForJob(job({ targetPrefix: "Folder", ...overrides }), sourcePath);
    // A named folder keeps its outer name, without its parent path.
    assert.equal(map({ sourcePrefix: "nodewarden" }, "nodewarden/x/y.txt"), "Folder/nodewarden/x/y.txt");
    assert.equal(map({ sourcePrefix: "a/nodewarden" }, "a/nodewarden/x/y.txt"), "Folder/nodewarden/x/y.txt");
    // A root source adds no level.
    assert.equal(map({ sourcePrefix: "" }, "docs/a.txt"), "Folder/docs/a.txt");
    assert.equal(map({ sourcePrefix: "" }, "a.txt"), "Folder/a.txt");
    // Selected folders keep their names and are never wrapped twice.
    assert.equal(map({ sourcePrefix: "", sourceFolders: ["nodewarden", "docs"] }, "nodewarden/x.txt"), "Folder/nodewarden/x.txt");
    assert.equal(map({ sourcePrefix: "", sourceFolders: ["nodewarden", "docs"] }, "docs/x.txt"), "Folder/docs/x.txt");
    assert.equal(map({ sourcePrefix: "parent", sourceFolders: ["parent/nodewarden"] }, "parent/nodewarden/x.txt"), "Folder/nodewarden/x.txt");
    assert.equal(map({ sourcePrefix: "nodewarden", sourceFolders: ["nodewarden"] }, "nodewarden/x.txt"), "Folder/nodewarden/x.txt");
    assert.equal(map({ sourcePrefix: "a", sourceFolders: ["a/b/nodewarden"] }, "a/b/nodewarden/x.txt"), "Folder/b/nodewarden/x.txt");
    // A single-file source lands under its own name once.
    assert.equal(map({ sourcePrefix: "docs/a.txt" }, "docs/a.txt"), "Folder/a.txt");
    assert.equal(map({ sourcePrefix: "a.txt" }, "a.txt"), "Folder/a.txt");
    // Outside the job scope there is no target.
    assert.equal(map({ sourcePrefix: "docs" }, "other/a.txt"), null);
    assert.equal(map({ sourcePrefix: "", sourceFolders: ["docs"] }, "other/a.txt"), null);
  });

  it("keeps the outer folder name when syncing one folder, scoped or not", async (t) => {
    const { dest, store, run } = await fixture(t);
    const plain = await run(job({ id: "outer", sourcePrefix: "a", targetPrefix: "Folder" }));
    assert.deepEqual((await store.listItems(plain.id)).map(item => item.targetPath), ["Folder/a/sub/keep.txt"]);
    assert.ok(await dest.head("Folder/a/sub/keep.txt"));
    assert.equal(await dest.head("Folder/sub/keep.txt"), null);
    assert.equal((await store.getSnapshot("outer", "a/sub/keep.txt"))?.targetPath, "Folder/a/sub/keep.txt");

    const scoped = await run(job({ id: "outer-scoped", sourcePrefix: "a", sourceFolders: ["a"], targetPrefix: "Folder2" }));
    assert.deepEqual((await store.listItems(scoped.id)).map(item => item.targetPath), ["Folder2/a/sub/keep.txt"]);
    assert.ok(await dest.head("Folder2/a/sub/keep.txt"));
    assert.equal(await dest.head("Folder2/sub/keep.txt"), null);

    const single = await run(job({ id: "outer-single", sourcePrefix: "a/sub/keep.txt", targetPrefix: "single" }));
    assert.deepEqual((await store.listItems(single.id)).map(item => item.targetPath), ["single/keep.txt"]);
    assert.ok(await dest.head("single/keep.txt"));
    assert.equal(await dest.head("single/keep.txt/keep.txt"), null);
  });

  it("mirror-trashes only snapshots recorded under the kept-folder mapping", async (t) => {
    const { dest, run, snapshot, trashCalls } = await fixture(t);
    const task = job({
      id: "outer-trash", sourcePrefix: "a", sourceFolders: ["a"],
      deletePolicy: "trash", mirrorDeletes: true,
    });
    await snapshot(task, "a/stale.txt", "backup/a/stale.txt");
    // A copy scattered by the old mapping is not attributed to the folder,
    // so mirror cleanup leaves it for manual removal instead of deleting it.
    await snapshot(task, "a/stale-old.txt", "backup/stale-old.txt");
    const result = await run(task);
    assert.equal(result.status, "success", JSON.stringify(result.errors));
    assert.ok(await dest.head("backup/a/sub/keep.txt"));
    assert.deepEqual(trashCalls, ["backup/a/stale.txt"]);
    assert.ok(await dest.head("backup/stale-old.txt"));
  });

  it("traverses a paginated S3 folder tree without listing or diffing its siblings", async (t) => {
    const { dest, run } = await fixture(t);
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const req = input instanceof Request ? input : new Request(input);
      const url = new URL(req.url);
      if (url.searchParams.has("list-type")) {
        const path = url.searchParams.get("prefix") ?? "";
        const cursor = url.searchParams.get("continuation-token");
        calls.push(`list:${path}:${cursor ?? ""}`);
        const folder = (key: string) => `<CommonPrefixes><Prefix>${key}</Prefix></CommonPrefixes>`;
        const file = (key: string) => `<Contents><Key>${key}</Key><Size>1</Size></Contents>`;
        const listings: Record<string, string> = {
          ":": folder("docs/") + folder("other/"),
          "docs/:": folder("docs/nested/") + "<IsTruncated>true</IsTruncated><NextContinuationToken>next</NextContinuationToken>",
          "docs/:next": file("docs/index.txt"),
          "docs/nested/:": file("docs/nested/inside.txt"),
        };
        return new Response(`<ListBucketResult>${listings[`${path}:${cursor ?? ""}`] ?? ""}</ListBucketResult>`);
      }
      calls.push(`${req.method}:${url.pathname}`);
      return new Response(req.method === "HEAD" ? null : "x", { headers: { "content-length": "1" } });
    };
    setDriverOverride("fake-s3", new S3Driver("fake-s3", {
      endpoint: "https://s3.example.test", bucket: "bucket", region: "auto",
      accessKeyId: "fake", secretAccessKey: "fake",
    }, fetchImpl));
    t.after(() => setDriverOverride("fake-s3", null));
    assert.deepEqual((await listSyncSourceFolders("fake-s3", "")).folders, ["docs", "other"]);
    const first = await listSyncSourceFolders("fake-s3", "docs");
    assert.deepEqual(first, { folders: ["docs/nested"], cursor: "next" });
    assert.deepEqual((await listSyncSourceFolders("fake-s3", "docs", first.cursor)).folders, []);
    calls.length = 0;
    const runResult = await run(job({ sourceStorageId: "fake-s3", sourceFolders: ["docs"] }));
    assert.equal(runResult.status, "success", JSON.stringify(runResult.errors));
    assert.equal(runResult.stats.copied, 2);
    assert.deepEqual(calls.filter(call => call.startsWith("list:")), [
      "list:docs/:", "list:docs/nested/:", "list:docs/:next",
    ]);
    assert.ok(await dest.head("backup/docs/nested/inside.txt"));
    assert.ok(calls.every(call => !call.includes("other")));
  });

  it("walks nested and later pages for legacy OneDrive and Google Drive jobs", async (t) => {
    for (const type of ["onedrive", "gdrive"] as const) {
      const calls: string[] = [];
      class DirectoryDriver extends MemoryDriver {
        override readonly type = type;
        override async list(): Promise<never> {
          assert.fail("Legacy scan must use the pagated directory API");
        }
        async listDirectory(path: string, opts: { cursor?: string; limit: number }) {
          calls.push(`${path}:${opts.cursor ?? ""}`);
          if (path === "nested") return { items: [{ path: "nested/inside.txt", size: 1, updatedAt: 1 }] };
          if (opts.cursor) return { items: [{ path: "last.txt", size: 1, updatedAt: 1 }] };
          return {
            items: [{ path: "nested", size: 0, updatedAt: 1, isDir: true }], cursor: "next",
          };
        }
      }
      const id = `legacy-${type}`;
      setDriverOverride(id, new DirectoryDriver(id));
      t.after(() => setDriverOverride(id, null));
      const task = job({ sourceStorageId: id });
      const first = await listSourcePage(task, undefined);
      assert.deepEqual(first.items, []);
      assert.ok(first.nextCursor);
      const second = await listSourcePage(task, first.nextCursor);
      assert.deepEqual(second.items.map(item => item.path), ["nested/inside.txt"]);
      assert.ok(second.nextCursor);
      const last = await listSourcePage(task, second.nextCursor);
      assert.deepEqual(last.items.map(item => item.path), ["last.txt"]);
      assert.equal(last.nextCursor, undefined);
      assert.deepEqual(calls, [":", "nested:", ":next"]);
    }
  });

  it("streams both pages of a legacy S3 prefix including nested objects", async (t) => {
    const { dest, run } = await fixture(t);
    const cursors: (string | null)[] = [];
    const fetchImpl: typeof fetch = async input => {
      const req = input instanceof Request ? input : new Request(input);
      const url = new URL(req.url);
      if (url.searchParams.has("list-type")) {
        assert.equal(url.searchParams.get("delimiter"), null);
        assert.equal(url.searchParams.get("prefix"), "mount.v1/docs/");
        const cursor = url.searchParams.get("continuation-token");
        cursors.push(cursor);
        const key = cursor ? "docs/nested/inside.txt" : "docs/first&amp;file.txt";
        const more = cursor ? "" : "<IsTruncated>true</IsTruncated><NextContinuationToken>opaque&amp;next</NextContinuationToken>";
        return new Response(`<ListBucketResult><Contents><Key>mount.v1/${key}</Key><Size>1</Size></Contents>${more}</ListBucketResult>`);
      }
      if (req.method === "HEAD") return new Response(null, { status: 404 });
      return new Response("x", { headers: { "content-length": "1" } });
    };
    setDriverOverride("legacy-s3", new S3Driver("legacy-s3", {
      endpoint: "https://s3.example.test", bucket: "bucket", region: "auto",
      rootPrefix: "mount.v1", accessKeyId: "fake", secretAccessKey: "fake",
    }, fetchImpl));
    t.after(() => setDriverOverride("legacy-s3", null));
    const result = await run(job({ sourceStorageId: "legacy-s3", sourcePrefix: "docs" }));
    assert.equal(result.status, "success", JSON.stringify(result.errors));
    assert.deepEqual(cursors, [null, "opaque&next"]);
    assert.ok(await dest.head("backup/docs/nested/inside.txt"));
    assert.ok(await dest.head("backup/docs/first&file.txt"));
  });

  it("fails the whole run when a later folder is missing, before copying or trashing anything", async (t) => {
    const { run, dest, snapshot, trashCalls, store } = await fixture(t);
    const task = job({ sourceFolders: ["a", "missing"], deletePolicy: "trash", mirrorDeletes: true });
    await snapshot(task, "a/stale.txt", "backup/a/stale.txt");
    await snapshot(task, "missing/stale.txt", "backup/missing/stale.txt");
    const result = await run(task);
    assert.equal(result.status, "failed");
    assert.match(result.errors[0]?.message ?? "", /missing or inaccessible: \/missing/);
    assert.equal(result.stats.copied, 0);
    assert.ok((await store.listItems(result.id, "pending")).length > 0);
    assert.equal(await dest.head("backup/a/sub/keep.txt"), null);
    assert.deepEqual(trashCalls, []);
    assert.ok(await dest.head("backup/missing/stale.txt"));
    assert.ok(await dest.head("backup/a/stale.txt"));
  });

  it("preserves all targets when an external folder listing fails", async (t) => {
    const { run, snapshot, trashCalls, dest } = await fixture(t);
    const source = new MemoryDriver("offline");
    source.list = async () => { throw new Error("network unavailable"); };
    setDriverOverride(source.id, source);
    t.after(() => setDriverOverride(source.id, null));
    const task = job({ sourceStorageId: source.id, sourceFolders: ["a"], deletePolicy: "trash", mirrorDeletes: true });
    await snapshot(task, "a/stale.txt", "backup/a/stale.txt");
    const result = await run(task);
    assert.equal(result.status, "failed");
    assert.match(result.errors[0]?.message ?? "", /\/a: network unavailable/);
    assert.deepEqual(trashCalls, []);
    assert.ok(await dest.head("backup/a/stale.txt"));
  });

  it("retains excluded snapshots and targets when narrowing and resumes incremental sync when widening", async (t) => {
    const { run, dest, trashCalls, snapshot, primary, store } = await fixture(t);
    await addFolder("empty");
    const original = job({ deletePolicy: "trash", mirrorDeletes: true, conflict: "overwrite" });
    assert.equal((await run(original)).stats.copied, 3);
    const excluded = await store.getSnapshot(original.id, "outside/keep.txt");
    const removed = await store.getSnapshot(original.id, "b/keep.txt");
    assert.ok(excluded);
    assert.ok(removed);
    const selected = { ...original, ...parseJobBody({ sourceFolders: ["a", "empty"] }, original) };
    for (const [sourcePath, targetPath] of [
      ["a/stale.txt", "backup/a/stale.txt"],
      ["a/old-route.txt", "backup/outside/old-route.txt"],
      ["outside/stale.txt", "backup/outside/stale.txt"],
      ["empty/stale.txt", "backup/empty/stale.txt"],
    ]) await snapshot(selected, sourcePath, targetPath);
    const previous = await fileRepository.get("b-file");
    assert.ok(previous);
    // Remove the index record and object separately to simulate a missing source.
    await fileRepository.purgeMany([previous]);
    await primary.delete("files/b/keep.txt");

    const result = await run(selected);
    assert.equal(result.status, "success");
    assert.deepEqual(trashCalls, ["backup/a/stale.txt"]);
    assert.equal(await dest.head("backup/a/stale.txt"), null);
    for (const path of ["b/keep.txt", "outside/stale.txt", "outside/old-route.txt", "empty/stale.txt"]) {
      assert.ok(await dest.head(`backup/${path}`), path);
    }
    assert.deepEqual(await store.getSnapshot(original.id, "b/keep.txt"), removed);
    assert.deepEqual(await store.getSnapshot(original.id, "outside/keep.txt"), excluded);

    const widened = { ...selected, ...parseJobBody({ sourceFolders: ["a", "empty", "outside"] }, selected) };
    const resumed = await run(widened);
    assert.equal(resumed.status, "success");
    assert.equal(resumed.stats.copied, 0);
    const items = await store.listItems(resumed.id);
    assert.equal(items.find(item => item.sourcePath === excluded.sourcePath)?.status, "skipped");
    assert.deepEqual(await store.getSnapshot(original.id, excluded.sourcePath), excluded);
    assert.ok(await dest.head(excluded.targetPath));
  });

  it("resumes a pre-migration run and queued scan using its full-disk cursor and transfer items", async (t) => {
    const { store, close } = await roundTwoBucket();
    t.after(close);
    const { dest } = await fixture(t);
    const runId = "in-flight";
    const now = Date.now();
    const task = job({ id: "1", targetStorageId: "dest", targetPrefix: "backup" });
    delete task.sourceFolders;
    await store.saveJob(task);
    assert.equal(await store.tryLockJob(task.id, now + 10 * 60_000, now), true);
    assert.equal((await store.getJob("1"))?.sourceFolders, undefined);
    await store.saveRun({
      schemaVersion: SCHEMA_VERSION, id: runId, jobId: "1", trigger: "manual", mode: "incremental",
      status: "running", phase: "scan", cursor: "1", startedAt: now, leaseUntil: now + 60_000,
      stats: { scanned: 1, copied: 0, skipped: 0, deleted: 0, failed: 0, bytes: 0 }, errors: [],
    });
    await store.upsertItems([{
      id: "already-scanned", runId, jobId: "1", sourcePath: "a/sub/keep.txt",
      targetPath: "backup/a/sub/keep.txt", op: "put", status: "pending", size: 1,
      sourceVersion: "legacy-version", attempts: 0, createdAt: now, updatedAt: now,
    }]);
    const queued: SyncQueueMessage[] = [{ type: "scan", runId }];
    setSyncQueueOverride({ async send(message) { queued.push(message); } });
    t.after(() => setSyncQueueOverride(null));

    async function deliver(body: SyncQueueMessage | undefined) {
      assert.ok(body);
      assert.deepEqual(await handleSyncQueueBatch({
        queue: "folder-sync",
        messages: [{ body, ack() {}, retry() {} }],
      }), { acked: 1, retried: 0 });
    }
    await deliver(queued.shift());
    assert.equal((await store.getRun(runId))?.phase, "transfer");
    assert.equal((await store.getRun(runId))?.stats.scanned, 3);
    for (let remaining = 3; remaining > 0; remaining -= SYNC_BATCH_SIZE) {
      assert.equal(queued[0]?.type, "batch");
      await deliver(queued.shift());
    }
    assert.deepEqual(queued, []);
    const completed = await store.getRun(runId);
    assert.equal(completed?.status, "success", JSON.stringify(completed?.errors));
    assert.equal(completed?.stats.copied, 3);
    assert.equal((await store.getItem("already-scanned"))?.status, "done");
    for (const path of ["a/sub/keep.txt", "b/keep.txt", "outside/keep.txt"]) {
      assert.ok(await dest.head(`backup/${path}`), path);
    }
  });

  it("round-trips an old row and persists edits to and from folder scope", async () => {
    const bucket = new MemoryFolderBucket();
    const store = new R2SyncStore(bucket);
    const old = job({ id: "old", targetStorageId: "dest" });
    delete old.sourceFolders;
    await store.saveJob(old);
    const loaded = await store.getJob("old");
    assert.ok(loaded);
    assert.equal(loaded.sourceFolders, undefined);
    await store.saveJob({ ...loaded, ...parseJobBody({ sourceFolders: ["a/", "b"] }, loaded) });
    assert.deepEqual((await store.getJob("old"))?.sourceFolders, ["a", "b"]);
    await store.saveJob({ ...loaded, sourceFolders: [] });
    assert.equal((await store.getJob("old"))?.sourceFolders, undefined);
  });
});

describe("sync create form", () => {
  it("generates a localized name and skips names already in use", () => {
    const label = (number: number) => `同步任务 ${number}`;
    assert.equal(nextSyncName([], label), "同步任务 1");
    assert.equal(nextSyncName(["同步任务 3", " 同步任务 4 "], label), "同步任务 5");
  });

  it("uses a readable root and preserves storage-relative fields across save and edit", async () => {
    const sourcePrefix = "projects";
    const sourceFolders = foldersWithinSource(["projects/photos", "other", "projects-old"], sourcePrefix);
    const targetPrefix = targetChildPrefix("archives", " December ");
    const input = {
      name: "Custom name", sourceStorageId: "primary", sourcePrefix, sourceFolders,
      targetStorageId: "external", targetPrefix,
    };
    const store = new MemorySyncStore();
    const savedJob = { ...parseJobBody(input), id: "form", createdAt: 1, updatedAt: 1, schemaVersion: SCHEMA_VERSION };
    await store.saveJob(savedJob);
    const saved = await store.getJob(savedJob.id);
    assert.ok(saved);
    const edited = parseJobBody({ name: saved.name }, saved);
    assert.deepEqual(edited.sourceFolders, ["projects/photos"]);
    assert.equal(edited.sourcePrefix, "projects");
    assert.equal(edited.targetPrefix, "archives/December");
    assert.equal(edited.name, "Custom name");
    assert.equal(syncFolderLabel(edited.targetPrefix, "Storage root"), "/archives/December");
    assert.equal(syncFolderLabel("/", "Storage root"), "Storage root");
  });

  it("accepts a new destination child without path traversal or ambiguous escaping", () => {
    assert.equal(targetChildPrefix("", "归档"), "归档");
    for (const name of ["", " ", ".", "..", ".trash", "part/name", "part\\name", "%2f", "C:"]) {
      assert.equal(targetChildPrefix("", name), undefined, name);
    }
    assert.equal(targetChildPrefix(".trash/old", "archive"), undefined);
  });
});
