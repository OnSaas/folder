import { it } from "node:test";
import assert from "node:assert/strict";
import { createStorageQuotaRefresher, publicStorageQuota } from "./storage-quota";

const record = {
  id: "drive",
  type: "onedrive" as const,
  enabled: true,
  updatedAt: 1,
  usedBytes: 8,
  totalBytes: 10,
};

it("caches quota for five minutes per storage and refreshes edited records", async () => {
  let now = 0;
  let calls = 0;
  const refresh = createStorageQuotaRefresher({
    now: () => now,
    fetchQuota: async () => ({ usedBytes: ++calls }),
  });
  assert.equal((await refresh(record))?.usedBytes, 1);
  now = 299_999;
  assert.equal((await refresh(record))?.usedBytes, 1);
  assert.equal((await refresh({ ...record, id: "other", type: "gdrive" }))?.usedBytes, 2);
  now = 300_000;
  assert.equal((await refresh(record))?.usedBytes, 3);
  assert.equal((await refresh({ ...record, updatedAt: 2 }))?.usedBytes, 4);
});

it("skips disabled and unsupported storages", async () => {
  let calls = 0;
  const refresh = createStorageQuotaRefresher({ fetchQuota: async () => ({ usedBytes: ++calls }) });
  assert.equal(await refresh({ ...record, enabled: false }), null);
  assert.equal(await refresh({ ...record, type: "openlist" }), null);
  assert.equal(calls, 0);
});

it("falls back to stored bytes on failure and caches the failed lookup", async () => {
  let calls = 0;
  const refresh = createStorageQuotaRefresher({
    fetchQuota: async () => {
      calls++;
      throw new Error("quota unavailable");
    },
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(publicStorageQuota(record, await refresh(record)), { used: 8, total: 10, remaining: 2 });
  }
  assert.equal(calls, 1);
});

it("falls back after the timeout and ignores a late result", async () => {
  let finish!: (quota: { usedBytes: number }) => void;
  const slowQuota = new Promise<{ usedBytes: number }>((resolve) => { finish = resolve; });
  const refresh = createStorageQuotaRefresher({ fetchQuota: () => slowQuota, timeoutMs: 5 });
  assert.deepEqual(publicStorageQuota(record, await refresh(record)), { used: 8, total: 10, remaining: 2 });
  finish({ usedBytes: 4 });
  assert.equal(await refresh(record), null);
});

it("preserves unknown totals and validates remaining bytes", () => {
  assert.equal(publicStorageQuota({ totalBytes: 10 }), null);
  assert.deepEqual(publicStorageQuota(record, { usedBytes: 1 }), { used: 1, total: null, remaining: null });
  assert.deepEqual(publicStorageQuota(record, { usedBytes: 3, totalBytes: 10, remainingBytes: 6 }), {
    used: 3, total: 10, remaining: 6,
  });
  assert.deepEqual(publicStorageQuota(record, { usedBytes: 11, totalBytes: 10, remainingBytes: -1 }), {
    used: 11, total: 10, remaining: 0,
  });
});

it("returns cold and stale quota immediately, deduplicates refreshes and retries failures after 30 seconds", async () => {
  let now = 0;
  let calls = 0;
  let finish!: (quota: { usedBytes: number } | null) => void;
  const tasks: Promise<unknown>[] = [];
  const schedule = (task: Promise<unknown>) => tasks.push(task);
  const refresh = createStorageQuotaRefresher({
    now: () => now,
    fetchQuota: () => {
      calls++;
      return new Promise(resolve => { finish = resolve; });
    },
  });
  assert.equal(refresh(record, schedule), null);
  assert.equal(refresh(record, schedule), null);
  assert.equal(tasks[0], tasks[1]);
  assert.equal(calls, 1);
  finish({ usedBytes: 9 });
  await tasks[0];
  now = 299_999;
  assert.equal(refresh(record, schedule)?.usedBytes, 9);
  assert.equal(calls, 1);
  now++;
  assert.equal(refresh(record, schedule)?.usedBytes, 9);
  finish(null);
  await tasks[2];
  now += 29_999;
  assert.equal(refresh(record, schedule)?.usedBytes, 9);
  assert.equal(calls, 2);
  now++;
  assert.equal(refresh(record, schedule)?.usedBytes, 9);
  assert.equal(calls, 3);
  finish({ usedBytes: 10 });
  await tasks[3];
  assert.equal(refresh(record, schedule)?.usedBytes, 10);
});
