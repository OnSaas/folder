import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileClickAction } from "./file-click";

describe("fileClickAction", () => {
  it("opens from the name or surrounding surface in normal mode", () => {
    assert.equal(fileClickAction({ target: "surface", multiSelect: false }), "open");
  });

  it("selects from the icon in normal mode", () => {
    assert.equal(fileClickAction({ target: "icon", multiSelect: false }), "select");
  });

  it("toggles selection while multi-select is active", () => {
    assert.equal(fileClickAction({ target: "surface", multiSelect: true }), "select");
    assert.equal(fileClickAction({ target: "icon", multiSelect: true }), "select");
  });

  it("keeps deleted items in selection mode", () => {
    assert.equal(fileClickAction({ multiSelect: false, deleted: true }), "select");
  });
});

describe("file item templates", () => {
  for (const component of ["File", "MountFile"]) {
    const source = readFileSync(new URL(`../components/${component}.vue`, import.meta.url), "utf8");

    it(`${component} uses the shared click rules for its icon, name and surface`, () => {
      assert.match(source, /fileClickAction\(/);
      assert.match(source, /data-file-card[\s\S]*?@click\.stop="onCardClick(?:\(\))?"/);
      assert.match(source, /<button[^>]*data-file-select[^>]*:aria-pressed="selected"[^>]*@click\.stop="onCardClick\((?:\$event, )?'icon'\)"/);
      assert.match(source, /<button[^>]*data-file-name[^>]*@click\.stop="onCardClick(?:\(\))?"/);
    });

    it(`${component} places the menu at the end of full-width rows and grid footers`, () => {
      assert.doesNotMatch(source, /w-max/);
      assert.match(source, /w-full/);
      assert.match(source, /<FileMoreMenu v-if="dir === 'col'"/);
      assert.match(source, /<FileMoreMenu [^>]+\/>\s*<\/template>/);
    });
  }

  it("keeps the menu trigger right-aligned and stops click propagation", () => {
    const menu = readFileSync(new URL("../components/FileMoreMenu.vue", import.meta.url), "utf8");
    assert.match(menu, /data-file-menu[^>]*class="[^"]*ml-auto[^"]*shrink-0[^"]*"[^>]*@click\.stop/);
  });
});
