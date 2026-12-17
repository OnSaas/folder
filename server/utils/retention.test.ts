import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { H3Event } from "h3";
import { bucketRepository } from "../repositories/bucket";
import { fileRepository } from "../repositories/file";
import { MemoryDriver, setDriverOverride } from "../storage/drivers";
import { keys } from "../storage/keys";
import { setKvOverride } from "../storage/kv";
import { MemoryKv } from "../storage/memory";
import { deleteFiles, ensurePath, insertUpdateFile, moveFile, renameFile, restoreFiles } from "./db";
import { withFileMutationLock } from "./file-mutation-lock";
import { changeRetentionRule, executeRetention, listRetentionRules, previewRetention, retentionAfterUpload } from "./retention";
import { fileTypes, allowedExtensions } from "../../shared/utils/constants";

Object.assign(globalThis, { fileTypes, allowedExtensions });

class CountingKv extends MemoryKv {
  writes: string[] = [];
  override async set(key: string, value: unknown) {
    this.writes.push(key);
    return super.set(key, value);
  }
  override async del(key: string) {
    this.writes.push(key);
    return super.del(key);
  }
}

const scope = { name: "files", userId: "owner" };
let kv: CountingKv;
let driver: MemoryDriver;
let target: { folderId: string; path: string };

async function file(name: string, updatedAt: number, folderId = target.folderId, parent = "files/reports") {
  const path = `${parent}/${name}`;
  await driver.put(path, new Uint8Array([1, 2, 3]), { contentType: "text/plain" });
  return fileRepository.create({
    id: name, name, path, updatedAt, parentId: folderId, bucketName: scope.name,
    userId: scope.userId, type: "file", contentType: "text/plain", size: 3, createdAt: updatedAt,
  });
}

const configure = (keep: number, enabled = true) => changeRetentionRule(scope, target, { keep, enabled });
const trashNames = async () => (await fileRepository.listTrash(scope.userId)).map(file => file.name);

beforeEach(async () => {
  kv = new CountingKv();
  driver = new MemoryDriver();
  setKvOverride(kv);
  setDriverOverride("primary", driver);
  const folder = await ensurePath(scope.name, "files/reports", scope.userId);
  target = { folderId: folder.id, path: "reports" };
});

describe("folder retention", () => {
  it("previews by modified time and stable ID with zero writes, then moves and restores", async () => {
    await file("b.txt", 30);
    await file("a.txt", 30);
    await file("mid.txt", 20);
    const old = await file("old.txt", 10);
    kv.writes = [];
    await configure(2);
    assert.deepEqual(kv.writes, ["settings:retention-rules"]);
    kv.writes = [];
    const preview = await previewRetention(scope, target);
    assert.deepEqual(preview.items.map(file => [file.name, file.updatedAt, file.size]), [
      ["mid.txt", 20, 3], ["old.txt", 10, 3],
    ]);
    assert.equal(preview.kept, 2);
    assert.deepEqual(kv.writes, []);
    assert.deepEqual(await trashNames(), []);
    assert.equal((await executeRetention(scope, target)).count, 2);
    assert.equal(kv.writes.filter(key => key === keys.trash(scope.userId)).length, 1);
    assert.equal(kv.writes.filter(key => key === keys.children(scope.name, target.folderId)).length, 1);
    assert.equal(await driver.head(old.path), null);
    const saved = await fileRepository.get(old.id);
    assert.ok(saved?.trashKey && await driver.head(saved.trashKey));
    await restoreFiles(scope.name, [old.id]);
    assert.ok(await driver.head(old.path));
    assert.deepEqual(await trashNames(), ["mid.txt"]);
  });

  it("keeps stable ID order when timestamps tie at the cutoff", async () => {
    await file("b.txt", 20);
    await file("a.txt", 20);
    await configure(1);
    assert.deepEqual((await executeRetention(scope, target)).items.map(item => item.name), ["b.txt"]);
  });

  it("performs zero writes with no rule, a disabled rule, or exactly N files", async () => {
    await file("one.txt", 10);
    kv.writes = [];
    await retentionAfterUpload(scope, target.folderId, "web");
    assert.deepEqual(kv.writes, []);
    await configure(1, false);
    await file("two.txt", 20);
    kv.writes = [];
    await retentionAfterUpload(scope, target.folderId, "web");
    await assert.rejects(executeRetention(scope, target), { key: "disabled" });
    assert.deepEqual(kv.writes, []);
    await configure(2);
    kv.writes = [];
    assert.equal((await executeRetention(scope, target)).count, 0);
    assert.deepEqual(kv.writes, []);
    assert.deepEqual(await trashNames(), []);
  });

  it("rejects invalid limits, traversal, root and mounted storage without writes", async () => {
    kv.writes = [];
    for (const keep of [0, -1, 1.5, 1001, "2", null]) {
      await assert.rejects(changeRetentionRule(scope, target, { keep, enabled: true }), { key: "invalidCount" });
      await assert.rejects(previewRetention(scope, target, keep), { key: "invalidCount" });
    }
    await assert.rejects(previewRetention(scope, { ...target, path: "../reports" }, 1), { key: "invalidPath" });
    await assert.rejects(previewRetention(scope, { folderId: "root" }, 1), { key: "root" });
    await assert.rejects(previewRetention(scope, { ...target, storageId: "other" }, 1), { key: "mount" });
    assert.deepEqual(kv.writes, []);
  });

  it("moves only the oldest direct file at N+1 and skips nested and neighboring files", async () => {
    const child = await ensurePath(scope.name, "files/reports/nested", scope.userId);
    const other = await ensurePath(scope.name, "files/other", scope.userId);
    await file("nested.txt", 1, child.id, child.path);
    await file("other.txt", 1, other.id, other.path);
    await file("old.txt", 10);
    await file("new.txt", 20);
    await configure(1);
    assert.deepEqual(await trashNames(), []);
    assert.deepEqual((await executeRetention(scope, target)).items.map(item => item.name), ["old.txt"]);
    assert.ok(await driver.head("files/reports/nested/nested.txt"));
    assert.ok(await driver.head("files/other/other.txt"));
  });

  it("counts a same-name overwrite once and applies the web upload trigger after refreshing its time", async () => {
    const old = await file("overwrite.txt", 1);
    await file("second.txt", 20);
    await configure(1);
    const saved = await insertUpdateFile(scope.name, target.folderId, {
      userId: scope.userId, fullPath: old.path, size: 3, contentType: "text/plain",
    });
    assert.equal(saved.id, old.id);
    await retentionAfterUpload(scope, saved.parentId, "web");
    assert.deepEqual(await trashNames(), ["second.txt"]);
    assert.deepEqual((await fileRepository.listChildren(scope.name, target.folderId)).map(file => file.id), [old.id]);
  });

  it("records failures without rejecting upload completion and still moves other old files", async () => {
    await file("bad.txt", 1);
    await file("old.txt", 2);
    await file("new.txt", 3);
    await configure(1);
    const get = driver.get.bind(driver);
    driver.get = async (path, opts) => {
      if (path.endsWith("/bad.txt")) throw new Error("read failed");
      return get(path, opts);
    };
    await retentionAfterUpload(scope, target.folderId, "web");
    assert.deepEqual(await trashNames(), ["old.txt"]);
    assert.ok(await driver.head("files/reports/bad.txt"));
    assert.equal((await listRetentionRules(scope))[0].lastRun?.failed, 1);
  });

  it("keeps the original object when the trash index write fails", async () => {
    const old = await file("old.txt", 1);
    await file("latest.txt", 2);
    await configure(1);
    const set = kv.set.bind(kv);
    kv.set = async (key, value) => {
      if (key === keys.trash(scope.userId)) throw new Error("restore index unavailable");
      return set(key, value);
    };
    const result = await executeRetention(scope, target);
    assert.equal(result.count, 0);
    assert.equal(result.failed, 1);
    assert.ok(await driver.head(old.path));
    assert.ok(await fileRepository.getByPath(scope.name, old.path));
    assert.deepEqual(await trashNames(), []);
  });

  it("restores a trashed folder without bringing back independent retention items", async () => {
    await file("older.txt", 1);
    const latest = await file("latest.txt", 2);
    await configure(1);
    await executeRetention(scope, target);
    await deleteFiles(scope.name, [target.folderId]);
    assert.equal((await listRetentionRules(scope))[0].unavailableReason, "trashed");
    await restoreFiles(scope.name, [target.folderId]);
    assert.ok(await driver.head(latest.path));
    assert.deepEqual(await trashNames(), ["older.txt"]);
    const [rule] = await listRetentionRules(scope);
    assert.equal(rule.available, true);
    assert.equal(rule.unavailableReason, undefined);
    assert.equal(rule.enabled, true);
  });

  it("follows parent and child rules through rename and move without rewriting the aggregate", async () => {
    const child = await ensurePath(scope.name, "files/reports/nested", scope.userId);
    const destination = await ensurePath(scope.name, "files/archive", scope.userId);
    await configure(1);
    await changeRetentionRule(scope, { folderId: child.id }, { keep: 3, enabled: true });
    const trashed = await file("old.txt", 1);
    await file("latest.txt", 2);
    await executeRetention(scope, target);
    kv.writes = [];
    await renameFile(scope.name, target.folderId, "exports");
    await moveFile(scope.name, target.folderId, destination.id);
    assert.equal(kv.writes.includes("settings:retention-rules"), false);
    const rules = await listRetentionRules(scope);
    assert.deepEqual(rules.map(rule => rule.path), ["archive/exports", "archive/exports/nested"]);
    await assert.rejects(executeRetention(scope, target), { key: "unavailable" });
    await restoreFiles(scope.name, [trashed.id]);
    assert.ok(await driver.head("files/archive/exports/old.txt"));
    assert.equal((await executeRetention(scope, rules[0])).count, 1);
  });

  it("suspends trashed folders and never binds to their replacements", async () => {
    await configure(1);
    await deleteFiles(scope.name, [target.folderId]);
    assert.deepEqual(await listRetentionRules(scope), [{
      ...target, keep: 1, enabled: true, available: false, unavailableReason: "trashed",
    }]);
    await assert.rejects(executeRetention(scope, target), { key: "unavailable" });
    const replacement = await ensurePath(scope.name, "files/reports", scope.userId);
    assert.notEqual(replacement.id, target.folderId);
    await file("one.txt", 1, replacement.id);
    await file("two.txt", 2, replacement.id);
    await retentionAfterUpload(scope, replacement.id, "web");
    assert.ok(await driver.head("files/reports/one.txt"));
    await changeRetentionRule(scope, { folderId: target.folderId }, null);
    assert.deepEqual(await listRetentionRules(scope), []);
  });

  it("lists a trashed rule successfully and deletes it with a Cloudflare DELETE body", async () => {
    await bucketRepository.create({
      ...scope, id: "bucket", size: 0, count: 0, createdAt: 1, updatedAt: 1,
    });
    await configure(10);
    await deleteFiles(scope.name, [target.folderId]);
    Object.assign(globalThis, {
      defineEventHandler: (handler: unknown) => handler,
      requireUserSession: async () => ({ user: { id: scope.userId } }),
      setResponseHeader: () => {},
      readBody: () => assert.fail("Worker DELETE must use the native request body"),
    });
    const { default: list } = await import("../api/retention/index.get");
    const { default: remove } = await import("../api/retention/index.delete");
    const request = new Request("https://example.test/api/retention", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folderId: target.folderId }),
    });
    assert.deepEqual(await list({ context: {} } as H3Event), [{
      ...target, keep: 10, enabled: true, available: false, unavailableReason: "trashed",
    }]);
    assert.deepEqual(await remove({
      context: { _platform: { cloudflare: { request } } },
    } as H3Event), []);
    assert.ok((await fileRepository.get(target.folderId))?.deletedAt);
  });

  it("serializes concurrent upload completions and keeps all trash entries", async () => {
    await configure(1);
    await Promise.all([1, 2, 3].map(time =>
      withFileMutationLock(scope.name, async () => {
        await file(`${time}.txt`, time);
        await retentionAfterUpload(scope, target.folderId, "web");
      })
    ));
    assert.deepEqual(await trashNames(), ["1.txt", "2.txt"]);
    assert.ok(await driver.head("files/reports/3.txt"));
  });

  it("treats a root-direct legacy folder missing fields and path indexes as available", async () => {
    const folderId = "legacy-flclash";
    const folder = {
      id: folderId, name: "FlClash", path: "FlClash", type: "folder",
      contentType: "folder", size: 0, updatedAt: 100,
    } as any;
    await kv.set(keys.file(folderId), folder);
    const files = ((await kv.get<string[]>(keys.userFiles(scope.userId))) ?? []);
    await kv.set(keys.userFiles(scope.userId), [...new Set([...files, folderId])]);
    await kv.set(keys.children(scope.name, "root"), [folderId]);
    const legacyFile = async (name: string, updatedAt: number) => {
      const path = `FlClash/${name}`;
      await driver.put(path, new Uint8Array([1, 2, 3]), { contentType: "text/plain" });
      await kv.set(keys.file(name), {
        id: name, name, path, type: "file", contentType: "text/plain",
        size: 3, createdAt: updatedAt, updatedAt,
      });
      const users = ((await kv.get<string[]>(keys.userFiles(scope.userId))) ?? []);
      if (!users.includes(name)) await kv.set(keys.userFiles(scope.userId), [...users, name]);
      const kids = ((await kv.get<string[]>(keys.children(scope.name, folderId))) ?? []);
      if (!kids.includes(name)) await kv.set(keys.children(scope.name, folderId), [...kids, name]);
    };
    await legacyFile("old.txt", 10);
    await legacyFile("mid.txt", 20);
    await legacyFile("new.txt", 30);
    target = { folderId, path: "FlClash" };
    await configure(2);
    const rules = await listRetentionRules(scope);
    assert.equal(rules[0].available, true);
    assert.equal(rules[0].path, "FlClash");
    assert.deepEqual((await previewRetention(scope, target)).items.map(item => item.name), ["old.txt"]);
    assert.equal((await executeRetention(scope, target)).count, 1);
    assert.equal(await driver.head("FlClash/old.txt"), null);
    assert.deepEqual(await trashNames(), ["old.txt"]);
    await restoreFiles(scope.name, ["old.txt"]);
    assert.ok(await driver.head("FlClash/old.txt"));
    assert.deepEqual(await trashNames(), []);
  });

  it("uses the stored Anywhere- ID when a legacy folder names the root with a slash", async () => {
    const folderId = "legacy-anywhere";
    const path = "Anywhere-";
    target = { folderId, path };
    const legacyFolder = { id: folderId, name: path, path: `/${path}`, contentType: "folder", parentId: "/" };
    await kv.set(keys.file(folderId), legacyFolder);
    await kv.set(keys.userFiles(scope.userId), [folderId]);
    await kv.set(keys.children(scope.name, "root"), [folderId]);
    await kv.set("settings:retention-rules", {
      [JSON.stringify([scope.userId, scope.name])]: [{ folderId, keep: 1, enabled: true }],
    });
    const nestedPath = "files/Anywhere-/Backup";
    await kv.set(keys.file("backup"), {
      id: "backup", name: "Backup", path: nestedPath, contentType: "folder",
      parentId: folderId, bucketName: scope.name, userId: scope.userId, updatedAt: 1,
    });
    await kv.set(keys.children(scope.name, folderId), ["backup"]);
    await file("old.txt", 2, folderId, "files/Anywhere-");
    const latest = await file("new.txt", 3, folderId, "files/Anywhere-");
    const nested = await file("nested.txt", 1, "backup", nestedPath);

    kv.writes = [];
    assert.deepEqual(await listRetentionRules(scope), [{ folderId, path, keep: 1, enabled: true, available: true }]);
    assert.deepEqual((await previewRetention(scope, target)).items.map(item => item.id), ["old.txt"]);
    assert.deepEqual(kv.writes, []);
    assert.deepEqual((await executeRetention(scope, target)).items.map(item => item.id), ["old.txt"]);
    await restoreFiles(scope.name, ["old.txt"]);
    assert.ok(await driver.head("files/Anywhere-/old.txt"));
    assert.ok(await driver.head(latest.path));
    assert.ok(await driver.head(nested.path));
    assert.equal((await fileRepository.get("backup"))?.deletedAt, undefined);

    for (const [fields, reason] of [
      [{ deletedAt: 100 }, "trashed"],
      [{ storageId: "mount" }, "other"],
      [{ userId: "other-owner" }, "other"],
    ] as const) {
      await kv.set(keys.file(folderId), { ...legacyFolder, ...fields });
      const [rule] = await listRetentionRules(scope);
      assert.equal(rule.available, false);
      assert.equal(rule.unavailableReason, reason);
      if (reason === "other") assert.equal(rule.path, "");
      await assert.rejects(executeRetention(scope, target), { key: "unavailable" });
    }

    await kv.del(keys.file(folderId));
    const replacement = await ensurePath(scope.name, "files/Anywhere-", scope.userId);
    assert.notEqual(replacement.id, folderId);
    const [rule] = await listRetentionRules(scope);
    assert.equal(rule.available, false);
    assert.equal(rule.unavailableReason, "missing");
    assert.equal(rule.path, "");
    await assert.rejects(executeRetention(scope, target), { key: "unavailable" });
  });

  it("uses a same-path legacy folder even when a duplicate sibling owns the path index", async () => {
    const folder = await ensurePath(scope.name, "files/FlClash", scope.userId);
    target = { folderId: folder.id, path: "FlClash" };
    await file("old.txt", 1, folder.id, "files/FlClash");
    await file("new.txt", 2, folder.id, "files/FlClash");
    await configure(1);
    const duplicate = await fileRepository.create({
      id: "duplicate-flclash", name: "FlClash", path: "files/FlClash",
      type: "folder", contentType: "folder", size: 0, parentId: "root",
      bucketName: scope.name, userId: scope.userId, count: 0,
      createdAt: 100, updatedAt: 100, deletedAt: null,
    });
    assert.equal((await fileRepository.getByPath(scope.name, "files/FlClash"))?.id, duplicate.id);
    const rules = await listRetentionRules(scope);
    assert.equal(rules[0].available, true);
    assert.equal(rules[0].path, "FlClash");
    assert.deepEqual((await previewRetention(scope, target)).items.map(item => item.name), ["old.txt"]);
    assert.equal((await executeRetention(scope, target)).count, 1);
    assert.deepEqual(await trashNames(), ["old.txt"]);
  });

  it("resolves a path-style parent reference and mixed prefix legacy file metadata", async () => {
    const parent = await ensurePath(scope.name, "files/Legacy", scope.userId);
    const folderId = "legacy-logs";
    await kv.set(keys.file(folderId), {
      id: folderId, name: "Logs", path: "files/Legacy/Logs", type: "folder",
      contentType: "folder", size: 0, parentId: "files/Legacy",
      bucketName: scope.name, userId: scope.userId, updatedAt: 100,
    });
    await kv.set(keys.path(scope.name, "files/Legacy/Logs"), folderId);
    const users = ((await kv.get<string[]>(keys.userFiles(scope.userId))) ?? []);
    await kv.set(keys.userFiles(scope.userId), [...new Set([...users, folderId])]);
    const legacyFile = async (name: string, updatedAt: number) => {
      const path = `Legacy/Logs/${name}`;
      await driver.put(path, new Uint8Array([1, 2, 3]), { contentType: "text/plain" });
      await kv.set(keys.file(name), {
        id: name, name, path, type: "file", contentType: "text/plain",
        size: 3, createdAt: updatedAt, updatedAt,
      });
      const all = ((await kv.get<string[]>(keys.userFiles(scope.userId))) ?? []);
      if (!all.includes(name)) await kv.set(keys.userFiles(scope.userId), [...all, name]);
      const kids = ((await kv.get<string[]>(keys.children(scope.name, folderId))) ?? []);
      if (!kids.includes(name)) await kv.set(keys.children(scope.name, folderId), [...kids, name]);
    };
    await legacyFile("old.txt", 10);
    await legacyFile("new.txt", 20);
    target = { folderId, path: "Legacy/Logs" };
    await configure(1);
    const rules = await listRetentionRules(scope);
    assert.equal(rules[0].available, true);
    assert.equal(rules[0].path, "Legacy/Logs");
    assert.equal((await executeRetention(scope, target)).count, 1);
    assert.ok(await driver.head("Legacy/Logs/new.txt"));
    assert.equal(await driver.head("Legacy/Logs/old.txt"), null);
    assert.deepEqual(await trashNames(), ["old.txt"]);
    assert.ok(parent.id);
    await restoreFiles(scope.name, ["old.txt"]);
    assert.ok(await driver.head("Legacy/Logs/old.txt"));
  });
});
