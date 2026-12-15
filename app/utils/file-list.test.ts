import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dedupeFiles } from "./file-list";

describe("dedupeFiles", () => {
  it("removes repeated ids", () => {
    const list = dedupeFiles([
      { id: "a", path: "/a" },
      { id: "a", path: "/a" },
    ]);
    assert.deepEqual(list.map((file) => file.id), ["a"]);
  });

  it("keeps one row per path for duplicated folder records", () => {
    const list = dedupeFiles([
      { id: "a", path: "/FlClash" },
      { id: "b", path: "/FlClash" },
      { id: "c", path: "/Other" },
    ]);
    assert.deepEqual(list.map((file) => file.id), ["a", "c"]);
  });

  it("keeps same-path entries in the trash view", () => {
    const list = dedupeFiles(
      [
        { id: "a", path: "/readme.txt" },
        { id: "b", path: "/readme.txt" },
      ],
      { keepSamePath: true }
    );
    assert.deepEqual(list.map((file) => file.id), ["a", "b"]);
  });
});
