import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileMenuGroups, type FileMenuHandlers } from "./file-menu";
import { selectableStorageTargets } from "./cross-targets";

const t = (key: string) => key;
const handlers: FileMenuHandlers = {
  select: () => {},
  favorite: () => {},
  trash: () => {},
  restore: () => {},
  rename: () => {},
  copy: () => {},
  move: () => {},
  crossCopy: () => {},
  crossMove: () => {},
  addSync: () => {},
  purge: () => {},
};

const baseFile = {
  id: "1",
  name: "readme.txt",
  path: "/readme.txt",
  type: "file",
};

const labels = (groups: any[][]) =>
  groups.flat().map((item) => item.label).filter(Boolean);

const groupLabels = (groups: any[][]) =>
  groups.map((group) => group.map((item) => item.label).filter(Boolean));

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

  it("keeps open disabled for folders and enables cross-storage actions", () => {
    const groups = fileMenuGroups({ ...baseFile, type: "folder" }, t, handlers);
    const items = groups.flat();
    assert.notEqual(
      items.find((item) => item.label === "operations.copyAcross")?.disabled,
      true
    );
    assert.notEqual(
      items.find((item) => item.label === "operations.moveAcross")?.disabled,
      true
    );
    assert.equal(items.find((item) => item.label === "file.open")?.disabled, true);
  });

  it("offers permanent delete for a trashed item", () => {
    const groups = fileMenuGroups(
      { ...baseFile, deletedAt: "2026-01-01T00:00:00.000Z" },
      t,
      handlers
    );
    assert.deepEqual(groupLabels(groups), [["file.restore"], ["file.deleteForever"]]);
  });

  it("groups open, edit, cross-storage, and trash", () => {
    const groups = fileMenuGroups(baseFile, t, handlers);
    assert.deepEqual(groupLabels(groups), [
      ["file.open", "file.openWith", "file.download"],
      ["file.select", "file.addFavorite", "file.rename", "file.makeCopy", "file.moveTo"],
      ["operations.copyAcross", "operations.moveAcross", "operations.addSync"],
      ["file.moveToTrash"],
    ]);
  });

  it("keeps retention in its own group ahead of trash", () => {
    const groups = fileMenuGroups(
      { ...baseFile, type: "folder" },
      t,
      { ...handlers, retention: () => {} }
    );
    assert.deepEqual(groupLabels(groups), [
      ["file.open", "file.download"],
      ["file.select", "file.addFavorite", "file.rename", "file.makeCopy", "file.moveTo"],
      ["operations.copyAcross", "operations.moveAcross", "operations.addSync"],
      ["retention.title"],
      ["file.moveToTrash"],
    ]);
  });
});

describe("selectableStorageTargets", () => {
  it("keeps an enabled OpenList storage as a target", () => {
    const targets = selectableStorageTargets(
      [
        { id: "primary", name: "System", type: "r2", enabled: true, readOnly: false },
        { id: "ol", name: "OpenList", type: "openlist", enabled: true, readOnly: false },
        { id: "ro", name: "Locked", type: "openlist", enabled: true, readOnly: true },
        { id: "off", name: "Off", type: "s3", enabled: false, readOnly: false },
      ],
      "primary"
    );
    assert.deepEqual(targets.map((item) => item.id), ["ol"]);
  });
});
