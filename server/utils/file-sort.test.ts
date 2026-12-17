import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sortFiles } from "./file-sort";

type Item = {
  id: string;
  name: string;
  type: string;
  createdAt: number;
  updatedAt: number;
};

const items: Item[] = [
  { id: "old", name: "z-old.txt", type: "file", createdAt: 10, updatedAt: 10 },
  { id: "mid", name: "a-mid.txt", type: "folder", createdAt: 30, updatedAt: 20 },
  { id: "new", name: "m-new.txt", type: "file", createdAt: 20, updatedAt: 30 },
];

describe("sortFiles", () => {
  it("defaults to updatedAt descending (newest first)", () => {
    assert.deepEqual(
      sortFiles(items, {}).map((item) => item.id),
      ["new", "mid", "old"]
    );
  });

  it("keeps folders and files mixed without folder priority", () => {
    assert.deepEqual(
      sortFiles(items, {}).map((item) => item.type),
      ["file", "folder", "file"]
    );
  });

  it("honours explicit sort field and direction", () => {
    assert.deepEqual(
      sortFiles(items, { sortBy: "createdAt", order: "desc" }).map((item) => item.id),
      ["mid", "new", "old"]
    );
    assert.deepEqual(
      sortFiles(items, { sortBy: "name", order: "asc" }).map((item) => item.id),
      ["mid", "new", "old"]
    );
  });

  it("breaks timestamp ties deterministically by name then id", () => {
    const tied: Item[] = [
      { id: "b", name: "same.txt", type: "file", createdAt: 1, updatedAt: 5 },
      { id: "a", name: "same.txt", type: "file", createdAt: 1, updatedAt: 5 },
      { id: "c", name: "alpha.txt", type: "file", createdAt: 1, updatedAt: 5 },
    ];
    assert.deepEqual(
      sortFiles(tied, {}).map((item) => item.id),
      ["c", "a", "b"]
    );
    assert.deepEqual(
      sortFiles(tied, { sortBy: "updatedAt", order: "asc" }).map((item) => item.id),
      ["c", "a", "b"]
    );
  });

  it("breaks name ties by id in both directions", () => {
    const tied: Item[] = [
      { id: "2", name: "same.txt", type: "file", createdAt: 1, updatedAt: 1 },
      { id: "1", name: "same.txt", type: "file", createdAt: 1, updatedAt: 1 },
    ];
    assert.deepEqual(
      sortFiles(tied, { sortBy: "name", order: "desc" }).map((item) => item.id),
      ["1", "2"]
    );
  });
});
