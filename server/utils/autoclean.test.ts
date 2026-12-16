import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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
import { nudgeAutoclean } from "../autoclean/nudge";
import type { D1Database } from "../sync/d1";
import type { DatabaseSync } from "node:sqlite";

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
  db: DatabaseSync;
  writes: string[];
  driver: MemoryDriver;
};

function sqliteAdapter(db: DatabaseSync): D1Database {
  return {
    prepare(query: string) {
      const stmt = db.prepare(query);
      let bound: unknown[] = [];
      const api = {
        bind(...values: unknown[]) {
          bound = values;
          return api;
        },
        async all<T = Record<string, unknown>>() {
          return { results: stmt.all(...(bound as never[])) as T[], success: true };
        },
        async first<T = Record<string, unknown>>() {
          return (stmt.get(...(bound as never[])) as T | undefined) ?? null;
        },
        async run() {
          const result = stmt.run(...(bound as never[]));
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
      return api;
    },
    async batch() {
      throw new Error("batch is unused");
    },
    async exec(query: string) {
      db.exec(query);
    },
  };
}

async function withDb(run: (ctx: Ctx) => Promise<void>, migrateState = true) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  const files = ["0001_sync.sql", "0002_sync_run_control.sql", "0003_file_events.sql", "0004_sync_run_guard.sql"];
  if (migrateState) files.push("0005_autoclean.sql");
  for (const name of files) db.exec(readFileSync(new URL(`../../migrations/${name}`, import.meta.url), "utf8"));
  const runtime = globalThis as { __env__?: Record<string, unknown> };
  const previous = runtime.__env__;
  runtime.__env__ = { ...previous, SYNC_DB: sqliteAdapter(db) };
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
    await run({ db, writes, driver });
  } finally {
    setAutocleanDirectory(null);
    setKvOverride(null);
    setDriverOverride("primary", null);
    resetAutocleanMemory();
    runtime.__env__ = previous;
    db.close();
  }
}

function insertRun(db: DatabaseSync, id: string, status: string, at: number) {
  db.prepare(`INSERT INTO sync_runs (id, job_id, trigger, mode, status, started_at, finished_at, created_at, updated_at)
    VALUES (?, 'job-keep', 'manual', 'incremental', ?, ?, ?, ?, ?)`).run(id, status, at, at, at, at);
}

function countOf(db: DatabaseSync, sql: string) {
  return Number((db.prepare(sql).get() as { n: number }).n);
}

function ids(db: DatabaseSync, table: string) {
  return (db.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as { id: string }[]).map((row) => row.id);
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
    await withDb(async ({ db, writes }) => {
      db.prepare("INSERT INTO sync_jobs (id, target_storage_id, created_at, updated_at) VALUES ('job-keep', 'backup', ?, ?)")
        .run(OLD, OLD);
      insertRun(db, "old-success", "success", OLD);
      insertRun(db, "failed", "failed", OLD);
      db.prepare("INSERT INTO sync_dead_letters (id, created_at) VALUES ('dead-1', ?)").run(OLD);
      const settingsWrites = writes.length;
      const result = await runAutoclean(NOW);
      assert.equal(result.skipped, "disabled");
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM sync_runs"), 2);
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM sync_jobs"), 1);
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM sync_dead_letters"), 1);
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM autoclean_state"), 0);
      assert.equal(writes.length, settingsWrites);
      assert.deepEqual(await readAutocleanSettings(), DEFAULT_AUTOCLEAN_SETTINGS);
    });
  });

  it("applies both limits to failed sync runs and dead letters while protecting active runs", async () => {
    await withDb(async ({ db }) => {
      db.prepare("INSERT INTO sync_jobs (id, target_storage_id, created_at, updated_at) VALUES ('job-keep', 'backup', ?, ?)")
        .run(OLD, OLD);
      db.prepare(`INSERT INTO sync_snapshots (job_id, source_path, target_path, version, size, synced_at)
        VALUES ('job-keep', 'a', 'b', '1', 4, ?)`).run(OLD);
      for (let i = 0; i < 12; i += 1) insertRun(db, `recent-${String(i).padStart(2, "0")}`, "success", RECENT + i * 1000);
      db.prepare("UPDATE sync_runs SET status = 'failed' WHERE id IN ('recent-00', 'recent-10')").run();
      db.prepare("UPDATE sync_runs SET status = 'error' WHERE id IN ('recent-01', 'recent-11')").run();
      insertRun(db, "old-success", "success", OLD);
      insertRun(db, "run-failed", "failed", OLD);
      insertRun(db, "run-error", "error", OLD);
      insertRun(db, "run-queued", "queued", OLD);
      insertRun(db, "run-running", "running", OLD);
      insertRun(db, "run-partial", "partial", OLD);
      insertRun(db, "run-cancelled", "cancelled", OLD);
      const item = db.prepare(`INSERT INTO transfer_items (id, run_id, job_id, source_path, target_path, status, size, created_at, updated_at)
        VALUES (?, ?, 'job-keep', 'a', 'b', ?, 1, ?, ?)`);
      item.run("ti-kept", "recent-11", "done", RECENT, RECENT);
      item.run("ti-done", "old-success", "done", OLD, OLD);
      item.run("ti-failed", "old-success", "failed", OLD, OLD);
      item.run("ti-orphan-old", "missing", "done", OLD, OLD);
      item.run("ti-orphan-new", "missing", "done", RECENT, RECENT);
      const event = db.prepare("INSERT INTO file_events (id, idempotency_key, payload, status, created_at) VALUES (?, ?, '{}', ?, ?)");
      for (let i = 0; i < 12; i += 1) event.run(`ev-${String(i).padStart(2, "0")}`, `k-${i}`, "processed", RECENT + i * 1000);
      event.run("ev-old", "k-old", "processed", OLD);
      event.run("ev-failed", "k-failed", "failed", OLD);
      event.run("ev-pending", "k-pending", "pending", OLD);
      db.prepare("INSERT INTO file_event_deliveries (event_id, job_id, run_id) VALUES ('ev-old', 'job-keep', 'old-success')").run();
      db.prepare("INSERT INTO file_event_deliveries (event_id, job_id, run_id) VALUES ('ev-11', 'job-keep', 'old-success')").run();
      const write = db.prepare("INSERT INTO system_write_log (id, bucket_name, path, stage, updated_at) VALUES (?, 'files', 'files/a', ?, ?)");
      for (let i = 0; i < 12; i += 1) write.run(`wr-${String(i).padStart(2, "0")}`, "completed", RECENT + i * 1000);
      write.run("wr-old", "completed", OLD);
      write.run("wr-conflict", "conflict", OLD);
      write.run("wr-prepared", "prepared", OLD);
      const outbox = db.prepare("INSERT INTO file_event_outbox (id, payload, committed, retry_at) VALUES (?, '{}', ?, ?)");
      outbox.run("ob-old", 1, OLD);
      outbox.run("ob-new", 1, RECENT);
      outbox.run("ob-open", 0, OLD);
      const dead = db.prepare("INSERT INTO sync_dead_letters (id, run_id, created_at) VALUES (?, ?, ?)");
      for (let i = 0; i < 12; i += 1) dead.run(`dead-${String(i).padStart(2, "0")}`, "run-failed", RECENT + i * 1000);
      dead.run("dead-old", null, OLD);
      dead.run("dead-queued", "run-queued", OLD);
      dead.run("dead-running", "run-running", OLD);

      assert.ok(await saveAutocleanSettings(enabledLogs));
      const result = await runAutoclean(NOW);
      assert.equal(result.deletedLogs > 0, true);
      assert.equal(result.failed, 0);

      const runs = new Set(ids(db, "sync_runs"));
      for (let i = 2; i < 12; i += 1) assert.ok(runs.has(`recent-${String(i).padStart(2, "0")}`));
      assert.equal(runs.has("recent-00"), false);
      assert.equal(runs.has("recent-01"), false);
      assert.equal(runs.has("old-success"), false);
      for (const id of ["run-failed", "run-error"]) assert.equal(runs.has(id), false);
      for (const id of ["run-queued", "run-running", "run-partial", "run-cancelled"]) assert.ok(runs.has(id));
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM sync_jobs"), 1);
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM sync_snapshots"), 1);
      assert.deepEqual(ids(db, "sync_dead_letters").sort(), [
        "dead-02", "dead-03", "dead-04", "dead-05", "dead-06", "dead-07",
        "dead-08", "dead-09", "dead-10", "dead-11", "dead-queued", "dead-running",
      ]);

      const items = new Set(ids(db, "transfer_items"));
      assert.ok(items.has("ti-kept"));
      assert.ok(items.has("ti-failed"));
      assert.ok(items.has("ti-orphan-new"));
      assert.equal(items.has("ti-done"), false);
      assert.equal(items.has("ti-orphan-old"), false);

      const events = new Set(ids(db, "file_events"));
      assert.equal(events.has("ev-00"), false);
      assert.equal(events.has("ev-01"), false);
      assert.equal(events.has("ev-old"), false);
      assert.ok(events.has("ev-11"));
      assert.ok(events.has("ev-failed"));
      assert.ok(events.has("ev-pending"));
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM file_event_deliveries"), 1);
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM file_event_deliveries WHERE event_id = 'ev-11'"), 1);

      const writes = new Set(ids(db, "system_write_log"));
      assert.equal(writes.has("wr-old"), false);
      assert.ok(writes.has("wr-11"));
      assert.ok(writes.has("wr-conflict"));
      assert.ok(writes.has("wr-prepared"));
      const out = new Set(ids(db, "file_event_outbox"));
      assert.ok(out.has("ob-old"));
      assert.ok(out.has("ob-new"));
      assert.ok(out.has("ob-open"));
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM autoclean_state"), 1);
    });
  });

  it("does not delete when the last cleanup is still inside six hours", async () => {
    await withDb(async ({ db, writes }) => {
      insertRun(db, "old-success", "success", OLD);
      db.prepare("INSERT INTO autoclean_state (id, last_run_at) VALUES (1, ?)").run(NOW - 60_000);
      await saveAutocleanSettings(enabledLogs);
      writes.length = 0;
      const result = await runAutoclean(NOW);
      assert.equal(result.skipped, "throttled");
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM sync_runs"), 1);
      assert.equal(Number((db.prepare("SELECT last_run_at AS n FROM autoclean_state").get() as { n: number }).n), NOW - 60_000);
      assert.deepEqual(writes, []);
    });
  });

  it("expires failed runs and dead letters by age even below the count limit", async () => {
    await withDb(async ({ db }) => {
      insertRun(db, "old-failed", "failed", OLD);
      insertRun(db, "old-error", "error", OLD);
      insertRun(db, "recent-failed", "failed", RECENT);
      const dead = db.prepare("INSERT INTO sync_dead_letters (id, created_at) VALUES (?, ?)");
      dead.run("old-dead", OLD);
      dead.run("recent-dead", RECENT);

      await saveAutocleanSettings(enabledLogs);
      assert.deepEqual(await runAutoclean(NOW), {
        skipped: null, deletedLogs: 3, deletedTrash: 0, failed: 0,
      });
      assert.deepEqual(ids(db, "sync_runs"), ["recent-failed"]);
      assert.deepEqual(ids(db, "sync_dead_letters"), ["recent-dead"]);
    });
  });

  it("stops at the batch limit and continues on a later run", async () => {
    await withDb(async ({ db }) => {
      for (let i = 0; i < AUTOCLEAN_LOG_BATCH + 5; i += 1) insertRun(db, `run-${String(i).padStart(4, "0")}`, "success", OLD + i);
      insertRun(db, "run-running", "running", OLD);
      await saveAutocleanSettings({ ...enabledLogs, logKeepCount: 10, logKeepDays: 1 });
      const first = await runAutoclean(NOW);
      assert.equal(first.deletedLogs, AUTOCLEAN_LOG_BATCH);
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM sync_runs WHERE status = 'success'"), 5);
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM sync_runs WHERE status = 'running'"), 1);
      const second = await runAutoclean(NOW + 7 * 60 * 60 * 1000);
      assert.equal(second.deletedLogs, 5);
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM sync_runs WHERE status = 'success'"), 0);
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM sync_runs WHERE status = 'running'"), 1);
    });
  });

  it("creates the clock table on the first real deletion when the migration was not applied", async () => {
    await withDb(async ({ db }) => {
      insertRun(db, "old-success", "success", OLD);
      await saveAutocleanSettings({ ...enabledLogs, logKeepDays: 1 });
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'autoclean_state'"), 0);
      await runAutoclean(NOW);
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM sync_runs"), 0);
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM autoclean_state"), 1);
    }, false);
  });

  it("leaves the clock unset when there is nothing to remove", async () => {
    await withDb(async ({ db, writes }) => {
      insertRun(db, "fresh", "success", RECENT);
      await saveAutocleanSettings(enabledLogs);
      writes.length = 0;
      const result = await runAutoclean(NOW);
      assert.equal(result.skipped, "idle");
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM autoclean_state"), 0);
      assert.equal(writes.some((key) => key === keys.autoclean()), false);
    });
  });

  it("refuses an illegal save and does not delete on a legal save", async () => {
    await withDb(async ({ db }) => {
      insertRun(db, "old-success", "success", OLD);
      assert.equal(await saveAutocleanSettings({ ...enabledLogs, logKeepCount: 9 }), null);
      assert.equal(await saveAutocleanSettings({ ...enabledLogs, trashDays: "30" }), null);
      const saved = await saveAutocleanSettings({ ...enabledLogs, trashEnabled: true, trashDays: 30 });
      assert.equal(saved?.trashEnabled, true);
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM sync_runs"), 1);
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM autoclean_state"), 0);
    });
  });

  it("previews expired trash without deleting it", async () => {
    await withDb(async ({ db, driver }) => {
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
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM autoclean_state"), 0);
    });
  });

  it("purges expired top-level trash, including a folder tree, and leaves the rest", async () => {
    await withDb(async ({ driver }) => {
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
    await withDb(async ({ driver }) => {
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
    await withDb(async ({ db, driver }) => {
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
      assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM autoclean_state"), 0);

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
});
