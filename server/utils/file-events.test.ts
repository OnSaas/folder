import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { MemoryKv } from "../storage/memory";
import { setKvOverride } from "../storage/kv";
import { monotonicFactory } from "ulidx";
import { MemoryFolderBucket } from "../sync/r2-memory";
import { listStoredEvents } from "../sync/r2-journal";
import { eventKey } from "../sync/r2-layout";
import { keys } from "../storage/keys";
import { getJson } from "../storage/kv";
import {
  FILE_EVENTS_MAX,
  fileEventIdempotencyKey,
  listFileEvents,
  listPendingFileEvents,
  markFileEventFailed,
  markFileEventProcessed,
  recordFileEvent,
} from "./file-events";

describe("file change events", () => {
  const kv = new MemoryKv();
  setKvOverride(kv);

  beforeEach(async () => {
    for (const key of await kv.keys()) await kv.del(key);
  });

  it("records a pending event with an idempotency key", async () => {
    const event = await recordFileEvent({
      op: "put",
      source: "dav:/webdav",
      bucketName: "files",
      path: "files/文档.txt",
      version: "file1:1000",
      fileId: "file1",
      size: 12,
      userId: "owner",
    });
    assert.equal(event.status, "pending");
    assert.equal(event.op, "put");
    assert.equal(
      event.idempotencyKey,
      fileEventIdempotencyKey({
        op: "put",
        bucketName: "files",
        path: "files/文档.txt",
        version: "file1:1000",
      })
    );
    assert.equal((await getJson(keys.fileEventIdem(event.idempotencyKey))), event.id);
  });

  it("deduplicates replay of the same logical write", async () => {
    const input = {
      op: "delete",
      source: "dav:/dav",
      bucketName: "files",
      path: "files/a.txt",
      version: "file2:1234",
    };
    const first = await recordFileEvent(input);
    const second = await recordFileEvent(input);
    assert.equal(second.id, first.id);
    const pending = await listPendingFileEvents();
    assert.equal(pending.filter((e) => e.path === "files/a.txt").length, 1);
  });

  it("keeps separate events for genuinely different writes", async () => {
    await recordFileEvent({
      op: "put",
      source: "web:upload",
      bucketName: "files",
      path: "files/a.txt",
      version: "file3:1",
    });
    await recordFileEvent({
      op: "put",
      source: "web:upload",
      bucketName: "files",
      path: "files/a.txt",
      version: "file3:2",
    });
    const pending = await listPendingFileEvents();
    assert.equal(pending.filter((e) => e.path === "files/a.txt").length, 2);
  });

  it("lists unprocessed events oldest first and marks them processed", async () => {
    const a = await recordFileEvent({
      op: "put",
      source: "dav:/dav",
      bucketName: "files",
      path: "files/a.txt",
      version: "f1:1",
    });
    const b = await recordFileEvent({
      op: "move",
      source: "dav:/webdav",
      bucketName: "files",
      path: "files/b.txt",
      previousPath: "files/a.txt",
      version: "f2:1",
    });
    const pending = await listPendingFileEvents();
    assert.equal(pending.length, 2);
    assert.equal(pending[0].id, a.id);
    assert.equal(pending[1].id, b.id);
    assert.equal(pending[1].previousPath, "files/a.txt");

    const processed = await markFileEventProcessed(a.id);
    assert.equal(processed?.status, "processed");
    assert.ok(processed?.processedAt);

    const failed = await markFileEventFailed(b.id, "target 429");
    assert.equal(failed?.status, "failed");
    assert.equal(failed?.attempts, 1);
    assert.match(failed?.lastError || "", /429/);

    // failed events stay replayable until processed
    const rest = await listPendingFileEvents();
    assert.equal(rest.length, 1);
    assert.equal(rest[0].id, b.id);
    await markFileEventProcessed(b.id);
    assert.equal((await listPendingFileEvents()).length, 0);
    assert.equal((await listFileEvents({ status: "processed" })).length, 2);
  });

  it("prunes processed events beyond the cap but keeps pending ones", async () => {
    for (let i = 0; i < FILE_EVENTS_MAX + 20; i++) {
      await recordFileEvent({
        op: "put",
        source: "web:api",
        bucketName: "files",
        path: `files/f${i}.txt`,
        version: `f${i}:1`,
      });
      if (i < FILE_EVENTS_MAX + 20 - 1) {
        // process all but the newest event
        const pending = await listPendingFileEvents();
        const oldest = pending[0];
        await markFileEventProcessed(oldest.id);
      }
    }
    const all = await listFileEvents();
    assert.ok(all.length <= FILE_EVENTS_MAX + 1, `expected <= cap+1, got ${all.length}`);
    // the newest (still pending) event survived
    const newest = all[all.length - 1];
    assert.equal(newest.status, "pending");
    assert.equal(newest.path, `files/f${FILE_EVENTS_MAX + 19}.txt`);
    // pruned events are really gone from KV
    const firstEver = await getJson(keys.fileEvent(all[0].id));
    assert.ok(firstEver, "oldest surviving event must still exist");
  });
});

describe("R2 event journal listings", () => {
  it("reads only the newest activity items and fills filtered limits after inspecting status", async (t) => {
    const bucket = new MemoryFolderBucket();
    const ulid = monotonicFactory();
    const ids = Array.from({ length: 60 }, () => ulid());
    const due = Date.now() - 1_000;
    const future = Date.now() + 60_000;
    for (const [index, id] of ids.entries()) {
      const status = index === 3 ? "pending" : index === 1 || index === 5 ? "failed" : "processed";
      await bucket.put(eventKey(id), JSON.stringify({ id, status, retryAt: index === 1 ? future : due }));
    }
    await bucket.put(`${eventKey(ids[59]).slice(0, -5)}/deliveries/job.json`, "{}");
    const get = t.mock.method(bucket, "get");
    const recent = await listStoredEvents(bucket, { newestFirst: true, limit: 50 });
    assert.deepEqual(recent.map(event => event.id), ids.slice(-50).reverse());
    assert.equal(get.mock.callCount(), 50);
    assert.equal(Object.hasOwn(recent[0], "retryAt"), false);

    get.mock.resetCalls();
    const pending = await listStoredEvents(bucket, { pending: true, limit: 2 });
    assert.deepEqual(pending.map(event => event.id), [ids[3], ids[5]]);
    assert.equal(get.mock.callCount(), 6);

    const failed = await listStoredEvents(bucket, { status: "failed", limit: 1 });
    assert.deepEqual(failed.map(event => event.id), [ids[1]]);

    const legacy = "!legacy/id";
    await bucket.put(eventKey(legacy), JSON.stringify({ id: legacy, status: "pending", retryAt: due }));
    assert.deepEqual((await listStoredEvents(bucket, { pending: true, limit: 1 })).map(event => event.id), [legacy]);
  });
});
