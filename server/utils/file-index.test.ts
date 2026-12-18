import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_KV_TITLE, DEFAULT_R2_BUCKET, decodeKvValue, isLegacyIndexKey, mapLegacyIndex, migrationConfig, selectNamespace, verifyIndex,
} from "../../scripts/migrate-kv-index-to-r2.mjs";
import { fileRepository } from "../repositories/file";
import { favoriteRepository } from "../repositories/favorite";
import { setKvOverride } from "../storage/kv";
import { MemoryKv } from "../storage/memory";
import {
  FILE_INDEX_KEY, L2_INDEX_KEY, clearDirectoryIndexMemory, directoryShardKey, readDirectory, readFileIndex, type FileIndex,
} from "../storage/file-index";
import { MemoryFolderBucket } from "../sync/r2-memory";
import { putJson, readJson, type FolderPutOptions } from "../sync/r2-bucket";
import { trashObjectKey } from "../storage/drivers/types";
import { SCHEMA_VERSION, type FileRecord } from "../storage/types";
import { fileIndexStatus, reconcileFileIndex } from "./index-maintenance";
import { copyFileItem, moveFile, moveRecordsToTrash, purgeTrashed, renameFile, searchFiles } from "./db";
import { bucketRepository } from "../repositories/bucket";
import { planSystemCopy } from "../services/files";
import { keys } from "../storage/keys";
import { listSyncSourceFolders } from "../sync/source-folders";
import { clearDriverCache, MemoryDriver, setDriverOverride } from "../storage/drivers";

const scope = { name: "box", userId: "owner" };
const globals = globalThis as any;
let blob: MemoryFolderBucket;
let kv: MemoryKv;
let accessed: string[];
const indexKey = /^(file:|idx:(?:path:|children:|trash:|favorites:)|idx:user:.+:(?:files|root)$)/;
let savedGlobals: Map<string, unknown>;

class AuditedKv extends MemoryKv {
  override get<T>(key: string) { accessed.push(key); return super.get<T>(key); }
  override set(key: string, value: unknown, options?: { ttl: number }) {
    accessed.push(key);
    return super.set(key, value, options);
  }
  override del(key: string) { accessed.push(key); return super.del(key); }
}

function file(id: string, path = `box/${id}.txt`, extra: Partial<FileRecord> = {}): FileRecord {
  return {
    id, path, schemaVersion: SCHEMA_VERSION, name: path.split("/").at(-1)!, contentType: "text/plain",
    type: "text", size: 1, count: 0, parentId: "root", bucketName: scope.name, userId: scope.userId,
    createdAt: 1, updatedAt: 2, ...extra,
  };
}

function install(values: Record<string, unknown>) {
  for (const [key, value] of Object.entries(values)) {
    if (!savedGlobals.has(key)) savedGlobals.set(key, globals[key]);
    globals[key] = value;
  }
}

beforeEach(() => {
  savedGlobals = new Map();
  blob = new MemoryFolderBucket();
  accessed = [];
  kv = new AuditedKv();
  setKvOverride(kv);
  install({
    __env__: { BLOB: blob },
    createError: ({ status, message }: { status: number; message: string }) =>
      Object.assign(new Error(message), { statusCode: status }),
    useEvent: () => ({}),
    getCookie: () => "",
  });
});

afterEach(() => {
  assert.deepEqual(accessed.filter(key => indexKey.test(key)), []);
  setKvOverride(null);
  clearDriverCache();
  for (const [key, value] of savedGlobals) globals[key] = value;
});

test("R2 CRUD, path/children lookups, favorites, trash, restore and index purge are KV-independent", async () => {
  const parent = await fileRepository.create(file("folder", "box/folder", { type: "folder" }));
  const record = await fileRepository.create(file("first", "box/folder/first.txt", { parentId: parent.id }));
  await favoriteRepository.add(scope.userId, record.id);
  assert.deepEqual(await fileRepository.listRecursiveIds("box", [parent.id]), [parent.id, record.id]);
  assert.deepEqual(await fileRepository.listChildren("box", parent.id), [record]);
  const renamed = await fileRepository.update({ ...record, path: "box/renamed.txt", parentId: "root" });
  assert.equal(await fileRepository.getByPath("box", record.path), null);
  assert.deepEqual(await fileRepository.getByPath("box", renamed.path), renamed);
  const next = { ...renamed, deletedAt: Date.now() };
  assert.deepEqual((await fileRepository.markTrashed([{ before: renamed, next }])).failed, []);
  assert.equal(await fileRepository.getByPath("box", renamed.path), null);
  assert.equal((await fileRepository.listTrash(scope.userId))[0]?.id, renamed.id);
  await fileRepository.update({ ...next, deletedAt: null });
  assert.equal((await fileRepository.listTrash(scope.userId)).length, 0);
  assert.ok(await favoriteRepository.has(scope.userId, record.id));
  await fileRepository.purgeMany([renamed]);
  assert.equal(await fileRepository.get(renamed.id), null);
  assert.deepEqual(await favoriteRepository.list(scope.userId), []);
});

test("ETag conflicts reread and preserve unrelated concurrent records and favorites", async () => {
  await fileRepository.create(file("base"));
  blob.failNext(() => false);
  const put = blob.put.bind(blob);
  let interrupted = false;
  blob.put = async (key, value, options) => {
    if (key === FILE_INDEX_KEY && !interrupted) {
      interrupted = true;
      const snapshot = await readJson<FileIndex>(blob, key);
      snapshot!.value.records.push(file("parallel"));
      snapshot!.value.favorites.owner = ["parallel"];
      assert.ok(await putJson({ ...blob, put } as typeof blob, key, snapshot!.value, snapshot!.etag));
    }
    return put(key, value, options);
  };
  await fileRepository.create(file("late"));
  assert.deepEqual((await fileRepository.listByUser("owner")).map(row => row.id), ["base", "parallel", "late"]);
  assert.deepEqual(await favoriteRepository.list("owner"), ["parallel"]);
});

test("cache reuses an R2 fetch, protects returned records and invalidates after local commits and TTL", async () => {
  const get = blob.get.bind(blob);
  let reads = 0;
  blob.get = async key => { if (key === FILE_INDEX_KEY) reads++; return get(key); };
  await fileRepository.create(file("cache"));
  reads = 0;
  const cached = await fileRepository.get("cache");
  cached!.name = "caller change";
  assert.equal((await fileRepository.get("cache"))?.name, "cache.txt");
  await fileRepository.listChildren("box", "root");
  assert.equal(reads, 1);
  await fileRepository.create(file("new"));
  assert.ok(await fileRepository.get("new"));
  assert.equal(reads, 3);

  const snap = await readJson<FileIndex>(blob, FILE_INDEX_KEY);
  snap!.value.records.push(file("remote"));
  await putJson(blob, FILE_INDEX_KEY, snap!.value, snap!.etag);
  assert.equal(await fileRepository.get("remote"), null);
  const now = Date.now;
  try {
    Date.now = () => now() + 5_001;
    assert.ok(await fileRepository.get("remote"));
  } finally {
    Date.now = now;
  }
});

test("expired index reuses the parsed lookup when the conditional GET matches", async () => {
  await fileRepository.create(file("stable"));
  const lookup = await readFileIndex(blob);
  const get = blob.get.bind(blob);
  let conditionalReads = 0;
  blob.get = async (key, options) => {
    if (options?.onlyIf.etagDoesNotMatch) conditionalReads++;
    return get(key, options);
  };
  const now = Date.now;
  try {
    Date.now = () => now() + 5_001;
    assert.equal(await readFileIndex(blob), lookup);
    assert.equal(conditionalReads, 1);
    await fileRepository.create(file("new"));
    assert.notEqual(await readFileIndex(blob), lookup);
    assert.ok(await fileRepository.get("new"));
  } finally {
    Date.now = now;
  }
});

test("stale listings share a background ETag read and pick up the new index", async () => {
  await fileRepository.create(file("local"));
  const old = await readFileIndex(blob);
  const snapshot = (await readJson<FileIndex>(blob, FILE_INDEX_KEY))!;
  snapshot.value.records.push(file("remote"));
  await putJson(blob, FILE_INDEX_KEY, snapshot.value, snapshot.etag);
  const get = blob.get.bind(blob);
  let reads = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  blob.get = async (key, options) => {
    reads++;
    await gate;
    return get(key, options);
  };
  const now = Date.now;
  const tasks: Promise<unknown>[] = [];
  const schedule = (task: Promise<unknown>) => tasks.push(task);
  try {
    Date.now = () => now() + 5_001;
    assert.equal(await readFileIndex(blob, false, schedule), old);
    assert.equal(await readFileIndex(blob, false, schedule), old);
    assert.equal(reads, 1);
    release();
    await Promise.all(tasks);
    assert.ok((await readFileIndex(blob, false, schedule)).byId.has("remote"));
    assert.equal(reads, 1);
  } finally {
    release();
    Date.now = now;
  }
});

test("an index write wins over an older in-flight background read", async () => {
  await fileRepository.create(file("old"));
  const old = await readFileIndex(blob);
  const get = blob.get.bind(blob);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  blob.get = async (key, options) => {
    const result = await get(key, options);
    if (options) await gate;
    return result;
  };
  const now = Date.now;
  const tasks: Promise<unknown>[] = [];
  const schedule = (task: Promise<unknown>) => tasks.push(task);
  try {
    Date.now = () => now() + 5_001;
    assert.equal(await readFileIndex(blob, false, schedule), old);
    await fileRepository.create(file("new"));
    assert.ok((await readFileIndex(blob, false, schedule)).byId.has("new"));
    release();
    await Promise.all(tasks);
    assert.ok((await readFileIndex(blob, false, schedule)).byId.has("new"));
  } finally {
    release();
    Date.now = now;
  }
});

test("root and first-level listings read only the L2 cache, never the full index", async () => {
  await fileRepository.create(file("rootfile", "box/root.txt"));
  await fileRepository.create(file("first", "box/First", { type: "folder" }));
  await fileRepository.create(file("child", "box/First/child.txt", { parentId: "first" }));
  await fileRepository.create(file("second", "box/First/Second", { type: "folder", parentId: "first" }));
  await fileRepository.create(file("deep", "box/First/Second/deep.txt", { parentId: "second" }));
  clearDirectoryIndexMemory(blob);
  const get = blob.get.bind(blob);
  const reads: string[] = [];
  blob.get = async (key, options) => { reads.push(key); return get(key, options); };
  try {
    const root = await readDirectory(blob, "box", "root");
    assert.equal(root.source, "l2");
    assert.deepEqual(root.records.map(row => row.id).sort(), ["first", "rootfile"]);
    assert.deepEqual(root.measures.first, { count: 2, folderBytes: 2 });
    assert.equal(reads.includes(FILE_INDEX_KEY), false);
    assert.equal(reads.includes(L2_INDEX_KEY), true);
    reads.length = 0;
    const firstDir = await readDirectory(blob, "box", "first");
    assert.equal(firstDir.source, "l2");
    assert.deepEqual(firstDir.records.map(row => row.id).sort(), ["child", "second"]);
    assert.deepEqual(firstDir.measures.second, { count: 1, folderBytes: 1 });
    assert.equal(reads.includes(FILE_INDEX_KEY), false);
  } finally {
    blob.get = get;
  }
});

test("deep directories build a shard on demand and later reads hit the shard", async () => {
  await fileRepository.create(file("first", "box/First", { type: "folder" }));
  await fileRepository.create(file("second", "box/First/Second", { type: "folder", parentId: "first" }));
  await fileRepository.create(file("third", "box/First/Second/Third", { type: "folder", parentId: "second" }));
  await fileRepository.create(file("deep", "box/First/Second/Third/deep.txt", { parentId: "third" }));
  clearDirectoryIndexMemory(blob);
  const shardKey = directoryShardKey("box", "second");
  await blob.delete(shardKey);
  const get = blob.get.bind(blob);
  const reads: string[] = [];
  blob.get = async (key, options) => { reads.push(key); return get(key, options); };
  try {
    const first = await readDirectory(blob, "box", "second");
    assert.equal(first.source, "shard");
    assert.deepEqual(first.records.map(row => row.id), ["third"]);
    assert.equal(reads.includes(FILE_INDEX_KEY), true);
    const stored = await blob.get(shardKey);
    assert.ok(stored);
    assert.equal((JSON.parse(await stored.text!()) as { records: unknown[] }).records.length, 1);

    reads.length = 0;
    assert.equal((await readDirectory(blob, "box", "second")).source, "shard");
    assert.deepEqual(reads, []);

    clearDirectoryIndexMemory(blob);
    reads.length = 0;
    const second = await readDirectory(blob, "box", "second");
    assert.equal(second.source, "shard");
    assert.deepEqual(second.records.map(row => row.id), ["third"]);
    assert.equal(reads.includes(shardKey), true);
    assert.equal(reads.includes(FILE_INDEX_KEY), false);
  } finally {
    blob.get = get;
  }
});

test("writes update only the affected shards and are visible immediately", async () => {
  await fileRepository.create(file("first", "box/First", { type: "folder" }));
  await fileRepository.create(file("a", "box/First/A", { type: "folder", parentId: "first" }));
  await fileRepository.create(file("b", "box/First/B", { type: "folder", parentId: "first" }));
  await fileRepository.create(file("one", "box/First/A/one.txt", { parentId: "a" }));
  await fileRepository.create(file("two", "box/First/B/two.txt", { parentId: "b" }));
  clearDirectoryIndexMemory(blob);
  await readDirectory(blob, "box", "a");
  await readDirectory(blob, "box", "b");
  const keyA = directoryShardKey("box", "a");
  const keyB = directoryShardKey("box", "b");
  const beforeB = await blob.head(keyB);
  const beforeA = await blob.head(keyA);

  await fileRepository.create(file("three", "box/First/A/three.txt", { parentId: "a" }));
  assert.deepEqual((await readDirectory(blob, "box", "a")).records.map(row => row.id).sort(), ["one", "three"]);
  assert.notEqual((await blob.head(keyA))?.etag, beforeA?.etag);
  assert.equal((await blob.head(keyB))?.etag, beforeB?.etag);
  assert.equal((await readDirectory(blob, "box", "root")).measures.first.folderBytes, 3);

  const moved = await fileRepository.get("one");
  await fileRepository.update({ ...moved!, parentId: "b", path: "box/First/B/one.txt" }, moved);
  assert.deepEqual((await readDirectory(blob, "box", "a")).records.map(row => row.id), ["three"]);
  assert.deepEqual((await readDirectory(blob, "box", "b")).records.map(row => row.id).sort(), ["one", "two"]);
});

test("a corrupt shard is rebuilt from the full index", async () => {
  await fileRepository.create(file("first", "box/First", { type: "folder" }));
  await fileRepository.create(file("second", "box/First/Second", { type: "folder", parentId: "first" }));
  await fileRepository.create(file("deep", "box/First/Second/deep.txt", { parentId: "second" }));
  clearDirectoryIndexMemory(blob);
  await readDirectory(blob, "box", "second");
  const key = directoryShardKey("box", "second");
  await blob.put(key, "{broken");
  clearDirectoryIndexMemory(blob);
  const repaired = await readDirectory(blob, "box", "second");
  assert.deepEqual(repaired.records.map(row => row.id), ["deep"]);
  const stored = await blob.get(key);
  assert.equal((JSON.parse(await stored!.text!()) as { parentId: string }).parentId, "second");
});

test("an existing full index without shards generates the L2 cache and shards on first access", async () => {
  const records = [
    file("first", "box/First", { type: "folder" }),
    file("rootfile", "box/root.txt"),
    file("second", "box/First/Second", { type: "folder", parentId: "first" }),
    file("deep", "box/First/Second/deep.txt", { parentId: "second" }),
  ];
  await putJson(blob, FILE_INDEX_KEY, { version: 1, updatedAt: 1, records, favorites: { owner: ["deep"] } }, "*");
  clearDirectoryIndexMemory(blob);
  assert.equal(await blob.head(L2_INDEX_KEY), null);
  assert.equal(await blob.head(directoryShardKey("box", "second")), null);

  const root = await readDirectory(blob, "box", "root");
  assert.equal(root.source, "l2");
  assert.deepEqual(root.records.map(row => row.id).sort(), ["first", "rootfile"]);
  assert.ok(await blob.head(L2_INDEX_KEY));

  const second = await readDirectory(blob, "box", "second");
  assert.equal(second.source, "shard");
  assert.deepEqual(second.records.map(row => row.id), ["deep"]);
  assert.deepEqual(second.favorites.owner, ["deep"]);
  assert.ok(await blob.head(directoryShardKey("box", "second")));

  const full = await readJson<FileIndex>(blob, FILE_INDEX_KEY);
  assert.equal(full?.value.updatedAt, 1);
  assert.equal(full?.value.records.length, 4);
});

test("search is capped and system state is hidden from list, search, trash, favorites and the sync picker", async () => {
  await bucketRepository.create({ id: "b", ...scope, size: 0, count: 0, createdAt: 1, updatedAt: 1 });
  await kv.set(keys.owner(), scope.userId);
  const rows = Array.from({ length: 110 }, (_, index) => file(`sample-${index}`));
  rows.unshift(file("hidden", "box/.folder/sample.txt"));
  rows.unshift(file("deleted-state", ".folder/sample.txt", { deletedAt: 10 }));
  rows.unshift(file("hidden-folder", "box/.folder", { type: "folder" }));
  await putJson(blob, FILE_INDEX_KEY,
    { version: 1, updatedAt: 1, records: rows, favorites: { owner: ["hidden"] } }, "*");
  assert.equal((await searchFiles("box", " sample ", 999, "owner")).length, 100);
  assert.equal((await searchFiles("box", "sample", 2, "owner")).length, 2);
  assert.equal((await searchFiles("box", "sample", 0, "owner")).length, 50);
  assert.equal((await fileRepository.listChildren("box", "root")).length, 110);
  assert.deepEqual(await fileRepository.listTrash(scope.userId), []);
  assert.deepEqual(await fileRepository.getMany(await favoriteRepository.list(scope.userId)), []);
  assert.deepEqual((await listSyncSourceFolders("primary", "")).folders, []);
});

test("rebuild pages bodies and keeps surviving metadata, folders, favorite IDs and trash state", async () => {
  const stamp = Date.UTC(2026, 0, 1);
  const trashKey = trashObjectKey("box/trash.txt", stamp);
  await fileRepository.create(file("trash", "box/trash.txt", { deletedAt: stamp, trashKey, trashReason: "retention" }));
  await fileRepository.create(file("keep", "box/keep.txt", { dimensions: "12x10", metadata: { note: "keep me" } }));
  await fileRepository.create(file("empty", "box/empty", { type: "folder" }));
  await favoriteRepository.add("owner", "keep");
  await blob.put("box/keep.txt", "1234");
  await blob.put("box/new/sub/é.txt", "é");
  await blob.put("box/.folder/secret", "never");
  await blob.put(".folder/sync/untouched.json", "{}");
  await blob.put(trashKey, "old");
  const list = blob.list.bind(blob);
  blob.list = options => list({ ...options, limit: 1 });
  const scans: number[] = [];
  const result = await reconcileFileIndex(blob, scope, "rebuild", count => scans.push(count));
  assert.equal(result.scanned, 3);
  assert.equal(result.added, 3);
  assert.equal(result.updated, 2);
  assert.ok(scans.length >= 5);
  const keep = await fileRepository.get("keep");
  assert.equal(keep?.size, 4);
  assert.equal(keep?.createdAt, 1);
  assert.equal(keep?.updatedAt, 2);
  assert.equal(keep?.dimensions, "12x10");
  assert.deepEqual(keep?.metadata, { note: "keep me" });
  const rebuilt = await fileRepository.getByPath("box", "box/new/sub/é.txt");
  assert.equal(rebuilt?.size, 2);
  assert.equal((await fileRepository.get(rebuilt!.parentId))?.path, "box/new/sub");
  assert.ok(await fileRepository.get("empty"));
  assert.equal((await fileRepository.listTrash("owner"))[0]?.trashReason, "retention");
  assert.ok(await favoriteRepository.has("owner", "keep"));
  assert.equal(await (await blob.get(".folder/sync/untouched.json"))?.text?.(), "{}");
  const status = await fileIndexStatus(blob);
  assert.equal(status.count, 6);
  assert.equal(status.bytes, (await blob.head(FILE_INDEX_KEY))?.size);
  assert.ok(status.updatedAt);
});

test("incremental update adds, repairs drift and flags vanished bodies, then rebuild can remove them", async () => {
  await fileRepository.create(file("vanished"));
  await favoriteRepository.add("owner", "vanished");
  await fileRepository.create(file("drift"));
  await blob.put("box/drift.txt", "123456");
  await blob.put("box/new.txt", "new");
  const updated = await reconcileFileIndex(blob, scope, "update");
  assert.deepEqual([updated.added, updated.updated, updated.removed, updated.missing], [1, 2, 0, 1]);
  assert.equal((await fileRepository.get("vanished"))?.bodyMissing, true);
  const drift = await fileRepository.get("drift");
  assert.equal(drift?.size, 6);
  assert.equal(drift?.etag, (await blob.head("box/drift.txt"))?.httpEtag);
  const rebuilt = await reconcileFileIndex(blob, scope, "rebuild");
  assert.equal(rebuilt.removed, 1);
  assert.equal(await fileRepository.get("vanished"), null);
  assert.deepEqual(await favoriteRepository.list("owner"), []);
  assert.ok(await blob.head("box/drift.txt"));
});

for (const mode of ["rebuild", "update"] as const) {
  test(`${mode} retries after a concurrent upload and does not replace its index-only metadata`, async () => {
    await fileRepository.create(file("base"));
    await blob.put("box/base.txt", "base");
    const put = blob.put.bind(blob);
    let raced = false;
    blob.put = async (key, value, options?: FolderPutOptions) => {
      if (key === FILE_INDEX_KEY && options?.onlyIf && !raced) {
        raced = true;
        await blob.put("box/upload.txt", "uploaded");
        await fileRepository.create(file("upload", "box/upload.txt", { size: 8, dimensions: "10x20" }));
        await favoriteRepository.add("owner", "upload");
      }
      return put(key, value, options);
    };
    const attempts: number[] = [];
    await reconcileFileIndex(blob, scope, mode, (_count, attempt) => attempts.push(attempt));
    assert.ok(attempts.includes(2));
    assert.equal((await fileRepository.getByPath("box", "box/upload.txt"))?.id, "upload");
    assert.equal((await fileRepository.get("upload"))?.dimensions, "10x20");
    assert.deepEqual(await favoriteRepository.list("owner"), ["upload"]);
    assert.equal((await readFileIndex(blob)).document?.records.filter(row => row.path === "box/upload.txt").length, 1);
  });
}

test("a body-first writer can commit after maintenance recovered the same path", async () => {
  await blob.put("box/new.txt", "new");
  await reconcileFileIndex(blob, scope, "update");
  const inferred = await fileRepository.getByPath("box", "box/new.txt");
  await favoriteRepository.add("owner", inferred!.id);
  await fileRepository.create(file("upload", "box/new.txt", { dimensions: "1x2" }));
  assert.equal(await fileRepository.get(inferred!.id), null);
  assert.equal((await fileRepository.getByPath("box", "box/new.txt"))?.id, "upload");
  assert.deepEqual(await favoriteRepository.list("owner"), ["upload"]);
});

test("migration selects legacy index keys and verifies record counts and samples", () => {
  const live = file("live", "box/live.txt", { dimensions: "1x2" });
  const trash = file("trash", "box/trash.txt", { deletedAt: 10, trashKey: "trash/old" });
  const entries = [
    ["file:live", { ...live, visibility: "private" }],
    ["file:trash", trash],
    ["idx:user:owner:files", ["live", "trash"]],
    ["idx:user:owner:root", ["live"]],
    ["idx:path:box:box/live.txt", "live"],
    ["idx:children:box:root", ["live"]],
    ["idx:trash:owner", ["trash"]],
    ["idx:favorites:owner", ["live"]],
  ];
  assert.ok(entries.every(([key]) => isLegacyIndexKey(key)));
  assert.equal(isLegacyIndexKey("idx:user:owner:bucket"), false);
  assert.equal(isLegacyIndexKey("settings:sync-defaults"), false);
  const { index, skipped } = mapLegacyIndex(entries, 50);
  assert.deepEqual(skipped, []);
  assert.equal(index.records.length, 2);
  assert.deepEqual(index.records.find(row => row.id === "live"), live);
  assert.deepEqual(index.records.find(row => row.id === "trash"), trash);
  assert.deepEqual((index.favorites as { owner?: string[] }).owner, ["live"]);
  assert.deepEqual(verifyIndex(index, structuredClone(index)), { verifiedRecords: 2, verifiedSampleIds: ["trash", "live"] });
  assert.throws(() => verifyIndex(index, { ...index, records: [live] }), /count/);
});

test("migration accepts a raw ULID idx:path value and reports unparseable legacy values", () => {
  const id = "01M9TA5VP0H36B3DW6QVZPD9HG";
  assert.throws(() => JSON.parse(id), /Unexpected number in JSON/);
  assert.equal(decodeKvValue(id).value, id);
  assert.equal(decodeKvValue(`"${id}"`).value, id);
  assert.deepEqual(decodeKvValue(`["${id}"]`).value, [id]);
  assert.equal(decodeKvValue("{not json").error, "invalid JSON");

  const live = file(id, "box/live.txt", { userId: "", parentId: "", bucketName: "" });
  const other = file("other", "box/live.txt");
  const fromText = file("json", "box/json.txt");
  const entries = [
    ["file:" + id, live],
    ["file:other", other],
    ["file:json", JSON.stringify(fromText)],
    ["idx:path:box:box/live.txt", id],
    ["idx:path:box:box/json.txt", JSON.stringify("json")],
    ["idx:user:owner:files", id],
    ["idx:user:owner:root", id],
    ["idx:children:box:root", id],
    ["idx:trash:owner", id],
    ["idx:favorites:owner", id],
    ["file:broken", "{not json"],
    ["file:plain", "not-a-record"],
    ["file:incomplete", { id: "incomplete" }],
    ["idx:favorites:bad", "{nope"],
    ["idx:children:box:bad", 12],
    ["idx:trash:bad", ["keep", 1]],
    ["idx:user:bad:files", { nope: true }],
    ["idx:user:bad:root", ""],
    ["idx:path:box:box/nope.txt", ["not-a-string"]],
  ];
  const { index, skipped, unparsed } = mapLegacyIndex(entries, 50);
  assert.deepEqual(skipped, []);
  assert.deepEqual(index.records.map(row => row.id), ["other", id, "json"]);
  const migrated = index.records.find(row => row.id === id);
  assert.equal(migrated?.path, "box/live.txt");
  assert.equal(migrated?.userId, "owner");
  assert.equal(migrated?.parentId, "root");
  assert.equal(migrated?.bucketName, "box");
  assert.deepEqual(index.records.find(row => row.id === "json"), fromText);
  assert.deepEqual((index.favorites as { owner?: string[] }).owner, [id]);
  assert.equal(index.records.some(row => row.id === "incomplete" || row.id === "plain"), false);
  const reasons = Object.fromEntries(unparsed.map(row => [row.key, row.reason]));
  assert.equal(reasons["file:broken"], "invalid JSON");
  assert.equal(reasons["file:plain"], "file value is not a record for this key");
  assert.equal(reasons["file:incomplete"], "missing required metadata");
  assert.equal(reasons["idx:favorites:bad"], "invalid JSON");
  assert.equal(reasons["idx:children:box:bad"], "expected a string id or a list of strings");
  assert.equal(reasons["idx:trash:bad"], "expected a string id or a list of strings");
  assert.equal(reasons["idx:user:bad:files"], "expected a string id or a list of strings");
  assert.equal(reasons["idx:user:bad:root"], "empty value");
  assert.equal(reasons["idx:path:box:box/nope.txt"], "expected a file id string");
  assert.equal(Object.keys(reasons).length, 9);
});

test("migration config defaults to the folder-kv title and the folder R2 bucket", () => {
  const config = migrationConfig({
    CF_ACCOUNT_ID: "acct",
    CF_API_TOKEN: "token",
  } as NodeJS.ProcessEnv);
  assert.equal(config.accountId, "acct");
  assert.equal(config.token, "token");
  assert.equal(config.namespaceId, "");
  assert.equal(config.namespaceTitle, DEFAULT_KV_TITLE);
  assert.equal(config.bucket, DEFAULT_R2_BUCKET);
  assert.equal(config.bucketFrom, "default");
  const choice = { id: config.namespaceId, title: config.namespaceTitle };
  assert.deepEqual(selectNamespace([{ id: "ns", title: "folder-kv" }], choice), {
    id: "ns", title: "folder-kv", source: "title",
  });
  assert.equal(selectNamespace([], { id: "explicit", title: "folder-kv" }).source, "id");
  assert.throws(() => selectNamespace([], { id: "", title: "folder-kv" }), /folder-kv/);
  assert.throws(() => selectNamespace(
    [{ id: "a", title: "folder-kv" }, { id: "b", title: "folder-kv" }],
    choice,
  ), /Multiple/);
  const named = migrationConfig({
    CLOUDFLARE_ACCOUNT_ID: "acct",
    CLOUDFLARE_API_TOKEN: "token",
    CLOUDFLARE_KV_NAMESPACE_ID: "explicit",
    CLOUDFLARE_R2_BUCKET_NAME: "prod-bucket",
  } as NodeJS.ProcessEnv);
  assert.equal(named.namespaceId, "explicit");
  assert.equal(named.bucket, "prod-bucket");
  assert.equal(named.bucketFrom, "CLOUDFLARE_R2_BUCKET_NAME");
});

test("migration KV reader only issues GET requests", () => {
  const source = readFileSync(new URL("../../scripts/migrate-kv-index-to-r2.mjs", import.meta.url), "utf8");
  const reader = source.slice(source.indexOf("async function readKvIndex"), source.indexOf("function r2ApiUrl"));
  assert.match(reader, /method: "GET"/);
  assert.doesNotMatch(reader, /method:\s*"(PUT|POST|DELETE|PATCH)"/);
  assert.match(reader, /getText\(`\$\{base\}\/values\/\$\{encodeURIComponent\(key\)\}`\)/);
  assert.match(reader, /decodeKvValue\(text\)/);
  assert.match(reader, /response\.text\(\)/);
  assert.doesNotMatch(reader, /getJson\(`\$\{base\}\/values\//);
  assert.doesNotMatch(source, /storage\/kv\/namespaces\/\$\{[^}]+\}\/(bulk|values\/[^`]*",\s*\{[^}]*method:\s*"PUT")/);
});

for (const derived of ["l2", "shard"] as const) {
  test(`an older main commit cannot replace the newer ${derived} publication`, async () => {
    await fileRepository.create(file("first", "box/First", { type: "folder" }));
    await fileRepository.create(file("second", "box/First/Second", { type: "folder", parentId: "first" }));
    const key = derived === "l2" ? L2_INDEX_KEY : directoryShardKey("box", "second");
    const put = blob.put.bind(blob);
    let enter!: () => void;
    let resume!: () => void;
    const pending = new Promise<void>(resolve => { enter = resolve; });
    const resumeFirst = new Promise<void>(resolve => { resume = resolve; });
    let delayed = false;
    blob.put = async (target, value, options) => {
      if (target === key && !delayed) {
        delayed = true;
        enter();
        await resumeFirst;
      }
      return put(target, value, options);
    };
    const older = fileRepository.create(file("older", "box/First/Second/older.txt", { parentId: "second" }));
    await pending;
    try {
      await fileRepository.create(file("newer", "box/First/Second/newer.txt", { parentId: "second" }));
    } finally {
      resume();
      await older;
    }
    const source = await blob.head(FILE_INDEX_KEY);
    const cached = await readJson<{ indexEtag: string }>(blob, key);
    assert.equal(cached?.value.indexEtag, source?.httpEtag);
    clearDirectoryIndexMemory(blob);
    assert.deepEqual((await readDirectory(blob, "box", "second")).records.map(row => row.id), ["older", "newer"]);
  });
}

test("a failed main index read never publishes empty derived objects", async () => {
  await fileRepository.create(file("keep"));
  await blob.delete(L2_INDEX_KEY);
  clearDirectoryIndexMemory(blob);
  const get = blob.get.bind(blob);
  blob.get = async (key, options) => {
    if (key === FILE_INDEX_KEY) throw new Error("index unavailable");
    return get(key, options);
  };
  await assert.rejects(readDirectory(blob, "box", "root"), /index unavailable/);
  assert.equal(await blob.head(L2_INDEX_KEY), null);
  assert.equal(await blob.head(directoryShardKey("box", "root")), null);
});

test("rebuilds versionless or obsolete derived objects against the current main index", async () => {
  await fileRepository.create(file("first"));
  const old = await readJson<{ indexEtag?: string }>(blob, L2_INDEX_KEY);
  assert.ok(old);
  const current = await readJson<FileIndex>(blob, FILE_INDEX_KEY);
  assert.ok(current);
  const next = { ...current.value, records: [...current.value.records, file("external")] };
  await putJson(blob, FILE_INDEX_KEY, next, current.etag);
  for (const indexEtag of [old.value.indexEtag, undefined]) {
    await blob.put(L2_INDEX_KEY, JSON.stringify({ ...old.value, indexEtag }));
    clearDirectoryIndexMemory(blob);
    assert.deepEqual((await readDirectory(blob, "box", "root")).records.map(row => row.id), ["first", "external"]);
    assert.equal((await readJson<typeof old.value>(blob, L2_INDEX_KEY))?.value.indexEtag,
      (await blob.head(FILE_INDEX_KEY))?.httpEtag);
  }
});

test("a deep metadata change writes just its shard and favorites never enumerate shards", async () => {
  await fileRepository.create(file("first", "box/First", { type: "folder" }));
  await fileRepository.create(file("second", "box/First/Second", { type: "folder", parentId: "first" }));
  await fileRepository.create(file("leaf", "box/First/Second/leaf.txt", { parentId: "second" }));
  const puts: string[] = [];
  const scans: string[] = [];
  const put = blob.put.bind(blob);
  const list = blob.list.bind(blob);
  blob.put = async (key, value, options) => { puts.push(key); return put(key, value, options); };
  blob.list = async options => { scans.push(options?.prefix ?? ""); return list(options); };
  const leaf = await fileRepository.get("leaf");
  assert.ok(leaf);
  await fileRepository.update({ ...leaf, dimensions: "2x3" }, leaf);
  assert.deepEqual(puts.filter(key => key.includes(".folder/index")), [FILE_INDEX_KEY, directoryShardKey("box", "second")]);

  puts.length = 0;
  await favoriteRepository.add("owner", "leaf");
  assert.deepEqual(puts.filter(key => key.includes(".folder/index")), [FILE_INDEX_KEY, L2_INDEX_KEY]);
  assert.deepEqual(scans, []);
  const deep = await readDirectory(blob, "box", "second");
  assert.deepEqual(deep.favorites.owner, ["leaf"]);
  assert.equal(deep.records[0]?.dimensions, "2x3");
});

function pause() {
  let entered!: () => void;
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const released = new Promise<void>(resolve => { resume = resolve; });
  return { entered, resume, waiting, released };
}

test("purge loses its CAS to a restore after reading the trash snapshot", async () => {
  const driver = new MemoryDriver();
  setDriverOverride("primary", driver);
  const trashed = await fileRepository.create(file("racing-trash", "box/doc.txt", {
    deletedAt: 12, trashKey: ".trash/box/doc",
  }));
  await driver.put(trashed.trashKey!, new Uint8Array([9]), {});
  const barrier = pause();
  const put = blob.put.bind(blob);
  let hold = true;
  blob.put = async (key, value, options) => {
    if (key === FILE_INDEX_KEY && hold) {
      hold = false;
      barrier.entered();
      await barrier.released;
    }
    return put(key, value, options);
  };

  const purge = purgeTrashed("box", "owner", [trashed.id]);
  await barrier.waiting;
  try {
    await driver.put(trashed.path, new Uint8Array([9]), {});
    await fileRepository.update({ ...trashed, deletedAt: null, trashKey: null }, trashed);
  } finally {
    barrier.resume();
  }
  await assert.rejects(purge, { statusCode: 409 });
  assert.equal((await fileRepository.get(trashed.id))?.deletedAt, null);
  assert.ok(await driver.head(trashed.path));
  assert.ok(await driver.head(trashed.trashKey!));
});

test("partial purge removes successful entries and leaves claimed failures retryable", async () => {
  const driver = new MemoryDriver();
  setDriverOverride("primary", driver);
  const folder = await fileRepository.create(file("old-folder", "box/Album", { type: "folder", deletedAt: 12 }));
  const first = await fileRepository.create(file("old-a", "box/Album/a.txt", {
    deletedAt: 12, parentId: folder.id, trashKey: ".trash/box/a",
  }));
  const second = await fileRepository.create(file("old-b", "box/Album/b.txt", {
    deletedAt: 12, parentId: folder.id, trashKey: ".trash/box/b",
  }));
  const fresh = await fileRepository.create(file("new-a", first.path, {
    deletedAt: 20, parentId: folder.id, trashBatchId: "new", trashKey: ".trash/box/new-a",
  }));
  for (const row of [first, second, fresh]) await driver.put(row.trashKey!, new Uint8Array([9]), {});
  const remove = driver.delete.bind(driver);
  const barrier = pause();
  driver.delete = async path => {
    if (path === second.trashKey) {
      barrier.entered();
      await barrier.released;
      throw new Error("storage unavailable");
    }
    return remove(path);
  };
  const purge = purgeTrashed("box", "owner", [folder.id]);
  await barrier.waiting;
  try {
    const claimed = (await fileRepository.get(second.id))!;
    await assert.rejects(fileRepository.claimTrash([claimed], "restoring"), { statusCode: 409 });
  } finally {
    barrier.resume();
  }
  await assert.rejects(purge, /storage unavailable/);
  assert.equal(await fileRepository.get(first.id), null);
  assert.equal((await fileRepository.get(second.id))?.trashState, "purging");
  assert.ok(await driver.head(second.trashKey!));
  driver.delete = remove;
  assert.equal((await purgeTrashed("box", "owner", [folder.id])).deleted, 2);
  assert.ok(await fileRepository.get(fresh.id));
  assert.ok(await driver.head(fresh.trashKey!));
});

test("trash rejects a source overwritten while its body is being staged", async () => {
  const driver = new MemoryDriver();
  setDriverOverride("primary", driver);
  const source = await fileRepository.create(file("changing-source"));
  await driver.put(source.path, new Uint8Array([1]), {});
  const put = driver.put.bind(driver);
  const barrier = pause();
  driver.put = async (path, body, options, expected) => {
    if (path.startsWith(".trash/")) {
      barrier.entered();
      await barrier.released;
    }
    return put(path, body, options, expected);
  };
  const operation = moveRecordsToTrash("box", [source]);
  await barrier.waiting;
  try {
    await put(source.path, new Uint8Array([2]), {});
  } finally {
    barrier.resume();
  }
  const result = await operation;
  assert.equal(result.failed.length, 1);
  assert.deepEqual(result.moved, []);
  assert.equal((await fileRepository.getByPath("box", source.path))?.id, source.id);
  assert.deepEqual(new Uint8Array(await new Response((await driver.get(source.path))!.body).arrayBuffer()), new Uint8Array([2]));
});

test("same-path copy and rename keep the source, and concurrent copies have one owner", async () => {
  const driver = new MemoryDriver();
  setDriverOverride("primary", driver);
  const first = await fileRepository.create(file("first-copy"));
  const second = await fileRepository.create(file("second-copy"));
  await driver.put(first.path, new Uint8Array([1]), {});
  await driver.put(second.path, new Uint8Array([2]), {});
  assert.equal((await copyFileItem("box", first.id, first.name)).id, first.id);
  await renameFile("box", first.id, first.name);
  assert.ok(await driver.head(first.path));

  const copies = await Promise.allSettled([
    copyFileItem("box", first.id, "winner.txt"), copyFileItem("box", second.id, "winner.txt"),
  ]);
  assert.equal(copies.filter(result => result.status === "fulfilled").length, 1);
  assert.equal((await fileRepository.listByUser("owner")).filter(row => row.path === "box/winner.txt").length, 1);

  const metadata = await Promise.allSettled([
    fileRepository.create(file("race-a", "box/one-path")),
    fileRepository.create(file("race-b", "box/one-path")),
  ]);
  assert.equal(metadata.filter(result => result.status === "fulfilled").length, 1);
  assert.equal((await fileRepository.listByUser("owner")).filter(row => row.path === "box/one-path").length, 1);
});

test("directory moves validate the target chain again after a competing index commit", async () => {
  const source = await fileRepository.create(file("source-dir", "box/source", { type: "folder" }));
  const dest = await fileRepository.create(file("dest-dir", "box/dest", { type: "folder" }));
  await assert.rejects(moveFile("box", source.id, source.id), { statusCode: 409 });
  const put = blob.put.bind(blob);
  const barrier = pause();
  let hold = true;
  blob.put = async (key, value, options) => {
    if (key === FILE_INDEX_KEY && hold) {
      hold = false;
      barrier.entered();
      await barrier.released;
    }
    return put(key, value, options);
  };
  const move = moveFile("box", source.id, dest.id);
  await barrier.waiting;
  try {
    await fileRepository.update({ ...dest, path: "box/source/dest", parentId: source.id }, dest);
  } finally {
    barrier.resume();
  }
  await assert.rejects(move, { statusCode: 409 });
  assert.equal((await fileRepository.get(source.id))?.parentId, "root");
  await fileRepository.markTrashed([{ before: (await fileRepository.get(dest.id))!, next: { ...dest, deletedAt: 20 } }]);
  await assert.rejects(moveFile("box", source.id, dest.id), { statusCode: 404 });
});

test("recursive copy executes the source tree captured before any destination writes", async () => {
  const driver = new MemoryDriver();
  setDriverOverride("primary", driver);
  const source = await fileRepository.create(file("copy-tree", "box/source", { type: "folder" }));
  await fileRepository.create(file("copy-child", "box/source/a.txt", { parentId: source.id }));
  await driver.put("box/source/a.txt", new Uint8Array([1]), {});
  await assert.rejects(planSystemCopy("box", source, "box/source/nested", "owner"), { statusCode: 409 });
  const copy = await planSystemCopy("box", source, "box/copied", "owner");
  await fileRepository.create(file("late-child", "box/source/b.txt", { parentId: source.id }));
  await driver.put("box/source/b.txt", new Uint8Array([2]), {});
  await copy();
  assert.ok(await driver.head("box/copied/a.txt"));
  assert.equal(await driver.head("box/copied/b.txt"), null);
  assert.equal(await fileRepository.getByPath("box", "box/copied/b.txt"), null);
});
