import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { measureFolderTree, measureTrashFolder } from "./folder-measure";

describe("measureFolderTree", () => {
  const tree: Record<string, { id: string; type: string; size?: number; deletedAt?: number | null }[]> = {
    root: [
      { id: "a", type: "document", size: 10 },
      { id: "sub", type: "folder", size: 0 },
    ],
    sub: [{ id: "b", type: "document", size: 5 }],
  };

  it("sums descendant bytes and counts direct children", async () => {
    const measure = await measureFolderTree("root", async (id) => tree[id] || []);
    assert.equal(measure.count, 2);
    assert.equal(measure.folderBytes, 15);
  });

  it("falls back when the walk exceeds the budget", async () => {
    const measure = await measureFolderTree("root", async (id) => tree[id] || [], 1);
    assert.equal(measure.count, 2);
    assert.equal(measure.folderBytes, null);
  });
});

describe("measureTrashFolder", () => {
  it("counts direct trash children and sums nested file bytes", () => {
    const measure = measureTrashFolder("files/Album", [
      { path: "files/Album", type: "folder", size: 0 },
      { path: "files/Album/a.txt", type: "document", size: 4 },
      { path: "files/Album/sub", type: "folder", size: 0 },
      { path: "files/Album/sub/b.txt", type: "document", size: 6 },
      { path: "files/Other/c.txt", type: "document", size: 9 },
    ]);
    assert.equal(measure.count, 2);
    assert.equal(measure.folderBytes, 10);
  });
});
