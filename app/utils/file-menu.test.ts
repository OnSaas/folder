import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileMenuGroups, syncSubmenuItem, type FileMenuHandlers } from "./file-menu";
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

const syncItem = (groups: any[][]) =>
  groups.flat().find((item) => item.label === "operations.sync") as any;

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

  it("keeps open disabled for folders and enables sync submenu children", () => {
    const groups = fileMenuGroups({ ...baseFile, type: "folder" }, t, handlers);
    const sync = syncItem(groups);
    assert.equal(sync.disabled, undefined);
    assert.equal(sync.children[0].disabled, undefined);
    assert.equal(sync.children[1].disabled, undefined);
    assert.equal(sync.children[2].disabled, undefined);
    assert.equal(groups.flat().find((item) => item.label === "file.open")?.disabled, true);
  });

  it("offers permanent delete for a trashed item", () => {
    const groups = fileMenuGroups(
      { ...baseFile, deletedAt: "2026-01-01T00:00:00.000Z" },
      t,
      handlers
    );
    assert.deepEqual(groupLabels(groups), [["file.restore"], ["file.deleteForever"]]);
  });

  it("groups open, edit, sync submenu, and trash", () => {
    const groups = fileMenuGroups(baseFile, t, handlers);
    assert.deepEqual(groupLabels(groups), [
      ["file.open", "file.openWith", "file.download"],
      ["file.select", "file.addFavorite", "file.rename", "file.makeCopy", "file.moveTo"],
      ["operations.sync"],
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
      ["operations.sync"],
      ["retention.title"],
      ["file.moveToTrash"],
    ]);
  });

  it("keeps top-level labels free of flattened sync actions", () => {
    const topLevel = fileMenuGroups(baseFile, t, handlers)
      .flat()
      .map((item) => item.label);
    assert.equal(topLevel.includes("operations.copyAcross"), false);
    assert.equal(topLevel.includes("operations.moveAcross"), false);
    assert.equal(topLevel.includes("operations.addSync"), false);
  });

  it("orders sync submenu children", () => {
    const sync = syncItem(fileMenuGroups(baseFile, t, handlers));
    assert.deepEqual(
      sync.children.map((child: any) => child.label),
      ["operations.copyAcross", "operations.moveAcross", "operations.newSyncTask"]
    );
  });

  it("wires sync submenu children to their handlers", () => {
    const calls: string[] = [];
    const groups = fileMenuGroups(baseFile, t, {
      ...handlers,
      crossCopy: () => { calls.push("crossCopy"); },
      crossMove: () => { calls.push("crossMove"); },
      addSync: () => { calls.push("addSync"); },
    });
    const sync = syncItem(groups);
    for (const child of sync.children) child.onSelect();
    assert.deepEqual(calls, ["crossCopy", "crossMove", "addSync"]);
  });

  it("disables only move across when requested", () => {
    const item = syncSubmenuItem(
      t,
      {
        crossCopy: () => {},
        crossMove: () => {},
        addSync: () => {},
      },
      { disableMoveAcross: true }
    ) as any;
    assert.equal(item.disabled, undefined);
    assert.equal(item.children[0].disabled, undefined);
    assert.equal(item.children[1].disabled, true);
    assert.equal(item.children[2].disabled, undefined);
    assert.equal(item.children[2].label, "operations.newSyncTask");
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
