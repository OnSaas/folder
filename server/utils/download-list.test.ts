import { test } from "node:test";
import assert from "node:assert/strict";
import { expandDownloads, validDownloadIds } from "./download-list";

test("download selection requires 1–1000 nonempty IDs", () => {
  for (const invalid of [null, [], [1], [""], "a", Array(1001).fill("a")]) {
    assert.equal(validDownloadIds(invalid), false);
  }
  assert.ok(validDownloadIds(Array(1000).fill("a")));
});

test("expands live bucket descendants once and exposes only download metadata", () => {
  const item = (id: string, type = "file") => ({
    id, type, path: "/" + id, name: id, bucketName: "home", size: 9, objectPath: "private",
  });
  const root = item("root1", "folder");
  const sub = { ...item("sub", "folder"), path: "/root1/sub" };
  const empty = item("empty", "folder");
  const nested = { ...item("中文"), path: "/root1/sub/中文" };
  const other = { ...item("foreign"), bucketName: "away" };
  const deleted = { ...item("gone"), deletedAt: 1 };
  const items = [root, sub, empty, nested, other, deleted, item("top")];
  const byId = new Map(items.map(row => [row.id, row]));
  const children = (id: string) => id === root.id ? [sub, deleted, other] : id === sub.id ? [nested, root] : [];
  assert.deepEqual(expandDownloads("home", ["empty", "gone", "foreign"], byId, children),
    { count: 0, totalSize: 0, files: [] });
  assert.deepEqual(expandDownloads("home", ["root1", "sub", "中文", "top"], byId, children), {
    count: 2, totalSize: 18, files: [
      { id: "top", name: "top", path: "top", size: 9 },
      { id: "中文", name: "中文", path: "root1/sub/中文", size: 9 },
    ],
  });
});
