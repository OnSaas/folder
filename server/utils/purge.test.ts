import { describe, it } from "node:test";
import assert from "node:assert/strict";

(globalThis as any).createError = (opts: { status?: number; message?: string }) => {
  const err = new Error(opts.message || "error") as Error & { statusCode?: number };
  err.statusCode = opts.status;
  return err;
};

import { MemoryKv } from "../storage/memory";
import { setKvOverride } from "../storage/kv";
import { MemoryDriver } from "../storage/drivers/memory";
import { setDriverOverride } from "../storage/drivers";
import { userRepository } from "../repositories/user";
import { bucketRepository } from "../repositories/bucket";
import { fileRepository } from "../repositories/file";
import { keys } from "../storage/keys";
import { getList } from "../storage/kv";
import { deleteFiles, purgeTrashed } from "./db";

describe("purgeTrashed", () => {
  const kv = new MemoryKv();
  const driver = new MemoryDriver("primary");
  setKvOverride(kv);
  setDriverOverride("primary", driver);

  it("deletes the folder tree from R2 and KV", async () => {
    const now = Date.now();
    await userRepository.create({ id: "u-purge", name: "Purge", createdAt: now });
    await bucketRepository.create({
      id: "b-purge",
      name: "drive-purge",
      userId: "u-purge",
      size: 0,
      count: 0,
      createdAt: now,
      updatedAt: now,
    });
    await fileRepository.create({
      id: "folder-purge",
      name: "Album",
      contentType: "folder",
      type: "folder",
      size: 0,
      path: "drive-purge/Album",
      count: 1,
      parentId: "root",
      bucketName: "drive-purge",
      userId: "u-purge",
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    await fileRepository.create({
      id: "file-purge",
      name: "a.txt",
      contentType: "text/plain",
      type: "text",
      size: 4,
      path: "drive-purge/Album/a.txt",
      count: 0,
      parentId: "folder-purge",
      bucketName: "drive-purge",
      userId: "u-purge",
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    await driver.put("drive-purge/Album/a.txt", new Uint8Array([1, 2, 3, 4]), { contentType: "text/plain" });
    await fileRepository.create({
      id: "live-purge",
      name: "keep.txt",
      contentType: "text/plain",
      type: "text",
      size: 1,
      path: "drive-purge/keep.txt",
      count: 0,
      parentId: "root",
      bucketName: "drive-purge",
      userId: "u-purge",
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    await driver.put("drive-purge/keep.txt", new Uint8Array([9]), { contentType: "text/plain" });

    await deleteFiles("drive-purge", ["folder-purge"]);
    const trashed = await fileRepository.get("file-purge");
    assert.ok(trashed?.trashKey);
    assert.ok(await driver.head(trashed.trashKey));
    assert.equal(await driver.head("drive-purge/Album/a.txt"), null);

    const result = await purgeTrashed("drive-purge", "u-purge", ["folder-purge"]);
    assert.equal(result.deleted, 2);
    assert.equal(await fileRepository.get("folder-purge"), null);
    assert.equal(await fileRepository.get("file-purge"), null);
    assert.equal(await driver.head(trashed.trashKey), null);
    assert.deepEqual(await getList(keys.trash("u-purge")), []);
    assert.ok(await fileRepository.get("live-purge"));
    assert.ok(await driver.head("drive-purge/keep.txt"));

    await deleteFiles("drive-purge", ["live-purge"]);
    const emptied = await purgeTrashed("drive-purge", "u-purge", "all");
    assert.equal(emptied.deleted, 1);
    assert.equal(await fileRepository.get("live-purge"), null);
    assert.equal(await driver.head("drive-purge/keep.txt"), null);
  });
});
