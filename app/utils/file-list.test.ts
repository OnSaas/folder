import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FILE_LIST_GRID, dedupeFiles, fileKindKey, folderSizeText, omitFileIds } from "./file-list";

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
    assert.equal(fileKindKey("text/plain"), "text");
    assert.equal(fileKindKey("text/csv"), "excel");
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

describe("FILE_LIST_GRID", () => {
  it("keeps mobile rows as name plus menu and shares proportional desktop tracks", () => {
    assert.match(FILE_LIST_GRID, /grid-cols-\[minmax\(0,1fr\)_auto\]/);
    assert.match(
      FILE_LIST_GRID,
      /@min-\[36rem\]\/content:grid-cols-\[minmax\(0,42fr\)_minmax\(0,18fr\)_minmax\(0,25fr\)_minmax\(0,15fr\)_auto\]/
    );
  });

  it("is reused by list headers and rows across system and mounted lists", () => {
    for (const path of [
      "../components/App/View.vue",
      "../components/File.vue",
      "../components/MountFile.vue",
      "../components/FileSkeleton.vue",
    ]) {
      const source = readFileSync(new URL(path, import.meta.url), "utf8");
      assert.match(source, /import \{ FILE_LIST_GRID(?:, FILE_NAME_BUTTON)? \} from "~\/utils\/file-list"/);
      assert.match(source, /FILE_LIST_GRID/);
    }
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
