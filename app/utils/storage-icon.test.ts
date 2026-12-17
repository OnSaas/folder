import assert from "node:assert/strict";
import { test } from "node:test";
import { storageTypeIcon, storageTypeIcons } from "./storage-icon";

test("all six storage types have distinct Lucide icons", () => {
  const types = ["r2", "s3", "webdav", "openlist", "onedrive", "gdrive"] as const;
  assert.deepEqual(Object.keys(storageTypeIcons).sort(), [...types].sort());
  const icons = types.map((type) => storageTypeIcon(type));
  assert.equal(new Set(icons).size, types.length);
  for (const [index, type] of types.entries()) {
    assert.equal(icons[index], storageTypeIcons[type]);
    assert.match(icons[index], /^lucide:/);
    assert.notEqual(icons[index], "lucide:hard-drive");
  }
  assert.equal(storageTypeIcon("gdrive"), "lucide:triangle");
});

test("unknown and empty storage types fall back to a hard drive", () => {
  for (const type of ["unknown", "constructor", "", null, undefined]) {
    assert.equal(storageTypeIcon(type), "lucide:hard-drive");
  }
});
