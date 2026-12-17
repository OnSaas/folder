import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { planRestore, type RestoreNode } from "./restore-plan";

const node = (partial: RestoreNode): RestoreNode => partial;

describe("planRestore", () => {
  const parent = node({
    id: "parent",
    path: "files/docs",
    parentId: "root",
    type: "folder",
    deletedAt: 10,
    bucketName: "files",
  });
  const child = node({
    id: "child",
    path: "files/docs/notes.txt",
    parentId: "parent",
    type: "file",
    deletedAt: 10,
    bucketName: "files",
  });
  const sibling = node({
    id: "sibling",
    path: "files/other.txt",
    parentId: "root",
    type: "file",
    deletedAt: 9,
    bucketName: "files",
  });

  it("includes trashed descendants and ancestors, not siblings", () => {
    const plan = planRestore({
      bucketName: "files",
      requestedIds: ["child"],
      records: [parent, child, sibling],
      trash: [parent, child, sibling],
      livePaths: new Set(),
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.deepEqual(plan.orderedIds, ["parent", "child"]);
  });

  it("restores a folder together with everything under it", () => {
    const plan = planRestore({
      bucketName: "files",
      requestedIds: ["parent"],
      records: [parent, child, sibling],
      trash: [parent, child, sibling],
      livePaths: new Set(),
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.deepEqual(plan.orderedIds, ["parent", "child"]);
  });

  it("does not restore a later batch at the same path or under the same parent ID", () => {
    const fresh = { ...child, id: "fresh", trashBatchId: "recent" };
    const unrelated = { ...child, id: "unrelated", parentId: "different-folder" };
    const trash = [parent, child, fresh, unrelated];
    assert.deepEqual(planRestore({
      bucketName: "files", requestedIds: [parent.id], records: trash, trash, livePaths: new Set(),
    }), { ok: true, orderedIds: [parent.id, child.id] });
  });

  it("rejects a path that a live file already uses", () => {
    const plan = planRestore({
      bucketName: "files",
      requestedIds: ["child"],
      records: [parent, child],
      trash: [parent, child],
      livePaths: new Set(["files/docs/notes.txt"]),
    });
    assert.deepEqual(plan, { ok: false, error: "conflict" });
  });

  it("rejects two trashed items that share a path", () => {
    const duplicate = { ...child, id: "child-2" };
    const plan = planRestore({
      bucketName: "files",
      requestedIds: ["child", "child-2"],
      records: [child, duplicate],
      trash: [child, duplicate],
      livePaths: new Set(),
    });
    assert.deepEqual(plan, { ok: false, error: "conflict" });
  });

  it("ignores items that are not in the trash", () => {
    const live = { ...child, deletedAt: null };
    const plan = planRestore({
      bucketName: "files",
      requestedIds: ["child"],
      records: [live],
      trash: [],
      livePaths: new Set(),
    });
    assert.deepEqual(plan, { ok: true, orderedIds: [] });
  });
});
