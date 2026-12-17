import assert from "node:assert/strict";
import { test } from "node:test";
import { legacySystemId, systemFileSegments, systemFileUrl } from "../../shared/utils/system-file-url";
import { indexKey, putIndexRecord, type FileIndex } from "../storage/file-index";
import type { FileRecord } from "../storage/types";
import { resolveSystemFileLocation } from "./system-file-location";

const rootId = "01M34XW0JEWN4M38A3HBCMGXFY";
const fileId = "01M34XW0JEWN4M38A3HBCMGXFZ";

function row(id: string, name: string, overrides: Partial<FileRecord> = {}): FileRecord {
  return {
    id, name, path: `files/${name}`, parentId: "root", type: "folder",
    bucketName: "files", userId: "owner", contentType: "folder", size: 0,
    count: 0, schemaVersion: 1, createdAt: 1, updatedAt: 1, ...overrides,
  };
}

function resolve(records: FileRecord[], path: string, legacy = false) {
  const byId = new Map(records.map(record => [record.id, record]));
  const children = new Map<string, FileRecord[]>();
  for (const record of records) {
    const key = indexKey(record.bucketName, record.parentId);
    children.set(key, [...(children.get(key) ?? []), record]);
  }
  return resolveSystemFileLocation({ byId, children }, "files", "owner", path, legacy);
}

test("encodes and decodes each segment exactly once", () => {
  const path = "中文 空格/+@#?%/%2F.txt";
  const url = "/file/%E4%B8%AD%E6%96%87%20%E7%A9%BA%E6%A0%BC/%2B%40%23%3F%25/%252F.txt";
  assert.equal(systemFileUrl(path), url);
  assert.deepEqual(systemFileSegments(url.slice(6)), path.split("/"));
  assert.equal(systemFileUrl(""), "/");
  for (const invalid of ["%", "a%2Fb", "a//b", "%00"]) {
    assert.equal(systemFileSegments(invalid), null);
  }
});

test("keeps literal dot segments and escaped names distinct", () => {
  const url = systemFileUrl("./../~.");
  assert.equal(new URL(url, "https://example.test").pathname, url);
  assert.deepEqual(systemFileSegments(url.slice(6)), [".", "..", "~."]);
});

test("resolves by parent and name, allowing only folders as ancestors", () => {
  const settings = row(rootId, "settings");
  const file = row(fileId, "中文 +?#%@.txt", {
    parentId: rootId, path: "files/settings/中文 +?#%@.txt", type: "text",
  });
  const unrelated = row("0", file.name, { userId: "other", parentId: rootId });
  const otherBranch = row("1", file.name);
  const records = [settings, unrelated, file, otherBranch];
  assert.equal(systemFileUrl("settings"), "/file/settings");
  assert.deepEqual(resolve(records, "settings"), { record: settings });
  assert.deepEqual(resolve(records, "settings/" + encodeURIComponent(file.name)), { record: file });
  assert.equal(resolve(records, "settings/" + encodeURIComponent(file.name) + "/nested"), null);
  assert.equal(resolve(records, "Settings"), null);
});

test("both legacy forms resolve live IDs to current encoded names", () => {
  const root = row(rootId, "ink stone");
  const file = row(fileId, "备份.txt", { parentId: rootId, path: "files/ink stone/备份.txt", type: "text" });
  assert.deepEqual(resolve([root, file], rootId, true), { redirect: "/file/ink%20stone" });
  assert.deepEqual(resolve([root, file], fileId), { redirect: "/file/ink%20stone/%E5%A4%87%E4%BB%BD.txt" });
  const renamed = { ...file, name: "new.txt", path: "files/ink stone/new.txt" };
  assert.deepEqual(resolve([root, renamed], fileId), { redirect: "/file/ink%20stone/new.txt" });
  assert.equal(resolve([root, renamed], "ink%20stone/%E5%A4%87%E4%BB%BD.txt"), null);
});

test("a root name that looks like a legacy ID has its own canonical URL", () => {
  const old = row(rootId, "docs");
  const named = row(fileId, rootId);
  const encoded = systemFileUrl(rootId).slice(6);
  assert.equal(legacySystemId(encoded), null);
  assert.deepEqual(resolve([old, named], encoded), { record: named });
  assert.deepEqual(resolve([old, named], rootId), { redirect: "/file/docs" });
  assert.equal(resolve([named], rootId, true), null);
});

test("missing, trashed and foreign legacy records do not redirect", () => {
  const trashed = row(rootId, "old", { deletedAt: 10 });
  const replacement = row(fileId, "old");
  for (const records of [[], [trashed, replacement], [row(rootId, "old", { userId: "other" })]]) {
    assert.equal(resolve(records, rootId, true), null);
    assert.equal(resolve(records, rootId), null);
  }
  assert.deepEqual(resolve([trashed, replacement], "old"), { record: replacement });
  assert.equal(resolve([trashed], "old"), null);
  const child = row(fileId, "child", { parentId: rootId, path: "files/old/child" });
  assert.equal(resolve([trashed, child], fileId), null);
});

test("the index can retain same-name writes and path resolution is independent of record order", () => {
  const index: FileIndex = { version: 1, updatedAt: 0, records: [], favorites: {} };
  const file = row("0", "dup", { type: "text" });
  const winner = row(rootId, "dup");
  const folder = row(fileId, "dup");
  const child = row("child", "leaf", { parentId: rootId, path: "files/dup/leaf" });
  for (const record of [folder, winner, file, child]) putIndexRecord(index, record);
  assert.equal(index.records.length, 4);
  for (const records of [index.records, [...index.records].reverse()]) {
    assert.deepEqual(resolve(records, "dup"), { record: winner });
    assert.deepEqual(resolve(records, "dup/leaf"), { record: child });
    assert.deepEqual(resolve(records, fileId), { redirect: "/file/dup" });
  }
});
