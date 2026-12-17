import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SORT_BY,
  DEFAULT_SORT_ORDER,
  sortMountItems,
} from "./file-sort";

describe("file sort defaults", () => {
  it("defaults to updatedAt descending", () => {
    assert.equal(DEFAULT_SORT_BY, "updatedAt");
    assert.equal(DEFAULT_SORT_ORDER, "desc");
  });
});

describe("sortMountItems", () => {
  it("sorts mount items by updatedAt descending", () => {
    const items = [
      { id: "old", name: "old.txt", updatedAt: 10 },
      { id: "new", name: "new.txt", updatedAt: 30 },
      { id: "mid", name: "mid.txt", updatedAt: 20 },
    ];
    assert.deepEqual(
      sortMountItems(items).map((item) => item.id),
      ["new", "mid", "old"]
    );
  });

  it("places items without a modified time last in a stable order", () => {
    const items = [
      { id: "missing-b", name: "b.txt" },
      { id: "new", name: "new.txt", updatedAt: 30 },
      { id: "missing-a", name: "a.txt", updatedAt: null },
      { id: "zero", name: "z.txt", updatedAt: 0 },
      { id: "old", name: "old.txt", updatedAt: 10 },
    ];
    assert.deepEqual(
      sortMountItems(items).map((item) => item.id),
      ["new", "old", "missing-a", "missing-b", "zero"]
    );
    assert.deepEqual(
      sortMountItems([...items].reverse()).map((item) => item.id),
      ["new", "old", "missing-a", "missing-b", "zero"]
    );
  });

  it("breaks equal timestamps by name then id", () => {
    const items = [
      { id: "b", name: "same", updatedAt: 5 },
      { id: "a", name: "same", updatedAt: 5 },
      { id: "c", name: "alpha", updatedAt: 5 },
    ];
    assert.deepEqual(
      sortMountItems(items).map((item) => item.id),
      ["c", "a", "b"]
    );
  });
});
