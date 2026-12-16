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
import { clearDriverCache, setDriverOverride } from "../storage/drivers";
import { userRepository } from "../repositories/user";
import { bucketRepository } from "../repositories/bucket";
import { fileRepository } from "../repositories/file";
import {
  collectPrimaryFolder,
  collectRemoteFolder,
  copyFolderEntries,
  removePrimaryTree,
} from "./cross-storage";

describe("cross-storage folder transfer", () => {
  const kv = new MemoryKv();
  const primary = new MemoryDriver("primary");
  const openlist = new MemoryDriver("openlist");
  setKvOverride(kv);
  clearDriverCache();
  setDriverOverride("primary", primary);

  it("copies a primary folder onto an OpenList target and can move it away", async () => {
    const now = Date.now();
    await userRepository.create({ id: "u-cross", name: "Cross", createdAt: now });
    await bucketRepository.create({
      id: "b-cross",
      name: "files",
      userId: "u-cross",
      size: 0,
      count: 0,
      createdAt: now,
      updatedAt: now,
    });
    await fileRepository.create({
      id: "album",
      name: "Album",
      contentType: "folder",
      type: "folder",
      size: 0,
      path: "files/Album",
      count: 2,
      parentId: "root",
      bucketName: "files",
      userId: "u-cross",
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    await fileRepository.create({
      id: "album-a",
      name: "a.txt",
      contentType: "text/plain",
      type: "text",
      size: 3,
      path: "files/Album/a.txt",
      count: 0,
      parentId: "album",
      bucketName: "files",
      userId: "u-cross",
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    await fileRepository.create({
      id: "album-b",
      name: "b.txt",
      contentType: "text/plain",
      type: "text",
      size: 1,
      path: "files/Album/sub/b.txt",
      count: 0,
      parentId: "album",
      bucketName: "files",
      userId: "u-cross",
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    await primary.put("files/Album/a.txt", new Uint8Array([1, 2, 3]), { contentType: "text/plain" });
    await primary.put("files/Album/sub/b.txt", new Uint8Array([9]), { contentType: "text/plain" });

    const collected = await collectPrimaryFolder("files", "files/Album", "u-cross");
    assert.ok(collected);
    assert.equal(collected.entries.length, 2);
    const copied = await copyFolderEntries({
      src: primary,
      dst: openlist,
      entries: collected.entries,
      targetKey: "backup/Album",
    });
    assert.equal(copied.bytes, 4);
    assert.equal((await openlist.head("backup/Album/a.txt"))?.size, 3);
    assert.equal((await openlist.head("backup/Album/sub/b.txt"))?.size, 1);
    assert.ok(await primary.head("files/Album/a.txt"));

    await removePrimaryTree("files", collected.folderId);
    assert.equal(await fileRepository.getByPath("files", "files/Album"), null);
    assert.equal(await primary.head("files/Album/a.txt"), null);
    const trashed = await fileRepository.get("album-a");
    assert.ok(trashed?.deletedAt);
    assert.ok(trashed.trashKey);
    assert.ok(await primary.head(trashed.trashKey));
  });

  it("copies an OpenList folder into primary storage", async () => {
    await openlist.mkdir("Incoming");
    await openlist.put("Incoming/note.txt", new Uint8Array([7, 7]), { contentType: "text/plain" });
    const entries = await collectRemoteFolder(openlist, "Incoming");
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.rel, "note.txt");
    await copyFolderEntries({
      src: openlist,
      dst: primary,
      entries,
      targetKey: "files/Incoming",
      toPrimary: { bucketName: "files", userId: "u-cross", transferId: "xfer-1" },
    });
    const saved = await fileRepository.getByPath("files", "files/Incoming/note.txt");
    assert.equal(saved?.size, 2);
    assert.equal(saved?.userId, "u-cross");
    assert.ok(await openlist.head("Incoming/note.txt"));
  });
});
