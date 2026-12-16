import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileMenuGroups, type FileMenuHandlers } from "./file-menu";

const t = (key: string) => key;
const handlers: FileMenuHandlers = {
  select: () => {},
  favorite: () => {},
  trash: () => {},
  restore: () => {},
  rename: () => {},
  copy: () => {},
  move: () => {},
  publish: () => {},
  crossCopy: () => {},
  crossMove: () => {},
  addSync: () => {},
};

const baseFile = {
  id: "1",
  name: "readme.txt",
  path: "/readme.txt",
  type: "file",
};

const labels = (groups: any[][]) =>
  groups.flat().map((item) => item.label).filter(Boolean);

describe("fileMenuGroups open with", () => {
  it("omits open with for folders", () => {
    const groups = fileMenuGroups({ ...baseFile, type: "folder" }, t, handlers);
    assert.equal(labels(groups).includes("file.openWith"), false);
  });

  it("keeps open with and its editor child for files", () => {
    const groups = fileMenuGroups(baseFile, t, handlers);
    const openWith = groups
      .flat()
      .find((item) => item.label === "file.openWith") as any;
    assert.ok(openWith);
    assert.equal(openWith.children[0].label, "file.editor");
  });

  it("keeps the folder-only disabled states intact", () => {
    const groups = fileMenuGroups({ ...baseFile, type: "folder" }, t, handlers);
    const items = groups.flat();
    assert.equal(
      items.find((item) => item.label === "operations.copyAcross")?.disabled,
      true
    );
    assert.equal(
      items.find((item) => item.label === "operations.moveAcross")?.disabled,
      true
    );
    assert.equal(items.find((item) => item.label === "file.open")?.disabled, true);
  });
});
