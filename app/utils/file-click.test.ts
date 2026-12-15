import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileClickAction } from "./file-click";

describe("fileClickAction", () => {
  it("opens on a plain click when nothing is selected", () => {
    assert.equal(fileClickAction({ multiSelect: false }), "open");
  });

  it("toggles selection while multi-select is active", () => {
    assert.equal(fileClickAction({ multiSelect: true }), "select");
  });

  it("keeps deleted items in selection mode", () => {
    assert.equal(fileClickAction({ multiSelect: false, deleted: true }), "select");
  });
});
