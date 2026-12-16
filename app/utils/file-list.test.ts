import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dedupeFiles, fileKindKey, folderSizeText, omitFileIds } from "./file-list";

describe("folderSizeText", () => {
  const format = (bytes: number) => `${bytes} B`;
  const items = (count: number) => `${count} items`;

  it("shows a folder total when the bytes are known", () => {
    assert.equal(
      folderSizeText({ type: "folder", count: 2, folderBytes: 12 }, format, items),
      "12 B"
    );
  });

  it("shows the item count when the total cannot be computed", () => {
    assert.equal(
      folderSizeText({ type: "folder", count: 4, folderBytes: null }, format, items),
      "4 items"
    );
  });

  it("shows a file size and a dash for an empty file", () => {
    assert.equal(folderSizeText({ type: "document", size: 8 }, format, items), "8 B");
    assert.equal(folderSizeText({ type: "document", size: 0 }, format, items), "—");
  });
});

describe("fileKindKey", () => {
  it("keeps known kinds and falls back to other", () => {
    assert.equal(fileKindKey("pdf"), "pdf");
    assert.equal(fileKindKey("weird"), "other");
  });
});

describe("omitFileIds", () => {
  it("drops trashed ids and keeps the rest of the list", () => {
    const files = [
      { id: "a", name: "a" },
      { id: "b", name: "b" },
      { id: "c", name: "c" },
    ];
    assert.deepEqual(omitFileIds(files, ["b", "missing"]).map((file) => file.id), ["a", "c"]);
    assert.equal(omitFileIds(files, []), files);
    assert.equal(omitFileIds(files, ["nope"]), files);
  });
});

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
