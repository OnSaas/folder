import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileMenuGroups, syncSubmenuItem, type FileMenuItem, type FileMenuHandlers } from "./file-menu";
import { selectableStorageTargets } from "./cross-targets";

const t = (key: string) => key;
const handlers: FileMenuHandlers = {
  downloadZip: () => {},
  openFolder: () => {},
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

const labels = (groups: FileMenuItem[][]) =>
  groups.flat().map((item) => item.label).filter(Boolean);

const groupLabels = (groups: FileMenuItem[][]) =>
  groups.map((group) => group.map((item) => item.label).filter(Boolean));

const syncItem = (groups: FileMenuItem[][]) =>
  groups.flat().find((item) => item.label === "operations.sync");

describe("fileMenuGroups", () => {
  it("routes folders and batches to ZIP and disables a second request", () => {
    for (const batch of [false, true]) {
      const file = batch ? baseFile : { ...baseFile, type: "folder" };
      const download = fileMenuGroups(file, t, { ...handlers, downloading: true }, batch, batch)
        .flat().find(item => item.label === "file.download");
      assert.equal(download?.onSelect, handlers.downloadZip);
      assert.equal(download?.disabled, true);
    }
  });

  it("omits open with for folders", () => {
    const groups = fileMenuGroups({ ...baseFile, type: "folder" }, t, handlers);
    assert.equal(labels(groups).includes("file.openWith"), false);
  });

  it("keeps open with and its editor child for files", () => {
    const groups = fileMenuGroups(baseFile, t, handlers);
    const openWith = groups
      .flat()
      .find((item) => item.label === "file.openWith");
    assert.ok(openWith);
    assert.equal(openWith.children![0].label, "file.editor");
  });

  it("opens folders through the folder handler and enables sync submenu children", () => {
    let opened = false;
    const groups = fileMenuGroups({ ...baseFile, type: "folder" }, t, {
      ...handlers, openFolder: () => { opened = true; },
    });
    const sync = syncItem(groups);
    assert.equal(sync!.disabled, undefined);
    assert.equal(sync!.children![0].disabled, undefined);
    assert.equal(sync!.children![1].disabled, undefined);
    assert.equal(sync!.children![2].disabled, undefined);
    const open = groups.flat().find((item) => item.label === "file.open");
    assert.ok(open?.quick);
    open.onSelect?.();
    assert.equal(opened, true);
  });

  it("offers permanent delete for a trashed item", () => {
    const groups = fileMenuGroups(
      { ...baseFile, deletedAt: "2026-01-01T00:00:00.000Z" },
      t,
      handlers
    );
    assert.deepEqual(groupLabels(groups), [["file.restore", "file.deleteForever"]]);
    assert.ok(groups[0].every(item => item.quick));
    assert.equal(groups[0][1].color, "error");
  });

  it("marks the five file shortcuts and keeps the remaining actions in list groups", () => {
    const groups = fileMenuGroups(baseFile, t, handlers);
    assert.deepEqual(groupLabels(groups), [
      ["file.open", "file.rename", "file.addFavorite", "file.download", "file.moveToTrash"],
      ["file.openWith", "file.select", "file.makeCopy", "file.moveTo"],
      ["operations.sync"],
    ]);
    assert.deepEqual(groups.flat().filter(item => item.quick), groups[0]);
    assert.equal(groups[0][3].href, "/api/files/download/1");
    assert.equal(groups[0][4].color, "error");
  });

  it("keeps retention in the folder list and offers the unfavorite shortcut", () => {
    const groups = fileMenuGroups(
      { ...baseFile, type: "folder", isFavorite: "1" },
      t,
      { ...handlers, retention: () => {} }
    );
    assert.deepEqual(groupLabels(groups), [
      ["file.open", "file.rename", "file.removeFavorite", "file.download", "file.moveToTrash"],
      ["file.select", "file.moveTo"],
      ["operations.sync"],
      ["retention.title"],
    ]);
  });

  it("offers only applicable actions on selected items in a batch", () => {
    const groups = fileMenuGroups(baseFile, t, handlers, true, true);
    assert.deepEqual(groupLabels(groups), [["file.download", "file.moveToTrash"], ["file.deselect"]]);
    assert.deepEqual(groups.flat().filter(item => item.quick), groups[0]);

    const trash = fileMenuGroups({ ...baseFile, deletedAt: "today" }, t, handlers, true, true);
    assert.deepEqual(groupLabels(trash), [["file.restore", "file.deleteForever"], ["file.deselect"]]);
    assert.deepEqual(trash.flat().filter(item => item.quick), trash[0]);
  });

  it("keeps top-level labels free of flattened sync actions", () => {
    const topLevel = fileMenuGroups(baseFile, t, handlers)
      .flat()
      .map((item) => item.label);
    assert.equal(topLevel.includes("operations.copyAcross"), false);
    assert.equal(topLevel.includes("operations.moveAcross"), false);
    assert.equal(topLevel.includes("operations.newSyncTask"), false);
  });

  it("orders sync submenu children", () => {
    const sync = syncItem(fileMenuGroups(baseFile, t, handlers));
    assert.deepEqual(
      sync!.children!.map((child) => child.label),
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
    for (const child of sync!.children!) child.onSelect!();
    assert.deepEqual(calls, ["crossCopy", "crossMove", "addSync"]);
  });

  it("hides move across on read-only mounts", () => {
    const item = syncSubmenuItem(
      t,
      {
        crossCopy: () => {},
        crossMove: () => {},
        addSync: () => {},
      },
      { hideMoveAcross: true }
    );
    assert.equal(item.disabled, undefined);
    assert.deepEqual(item.children!.map((child) => child.label), [
      "operations.copyAcross", "operations.newSyncTask",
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
