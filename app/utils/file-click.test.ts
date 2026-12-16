import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileClickAction, resolveFileClick } from "./file-click";

class ClickNode {
  attrs: Record<string, string>;
  parent: ClickNode | null;
  constructor(attrs: Record<string, string> = {}, parent: ClickNode | null = null) {
    this.attrs = attrs;
    this.parent = parent;
  }
  closest(selector: string) {
    const name = selector.slice(1, -1);
    let node: ClickNode | null = this;
    while (node) {
      if (Object.prototype.hasOwnProperty.call(node.attrs, name)) return node;
      node = node.parent;
    }
    return null;
  }
}

const card = new ClickNode({ "data-file-card": "" });
const well = new ClickNode({}, card);
const thumbnail = new ClickNode({}, well);
const glyph = new ClickNode({ "data-file-select": "" }, well);
const glyphChild = new ClickNode({}, glyph);
const badge = new ClickNode({ "data-file-select": "", "data-retention-badge": "" }, well);
const name = new ClickNode({ "data-file-name": "" }, card);
const nameText = new ClickNode({}, name);
const rowBlank = new ClickNode({}, card);
const menu = new ClickNode({ "data-file-menu": "" }, card);
const menuIcon = new ClickNode({}, menu);

const click = (
  target: ClickNode,
  options: { multiSelect?: boolean; deleted?: boolean; shift?: boolean } = {}
) => resolveFileClick(target as unknown as EventTarget, {
  multiSelect: options.multiSelect ?? false,
  deleted: options.deleted,
  shift: options.shift,
});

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

  it("keeps shift-range clicks in the select branch", () => {
    assert.equal(fileClickAction({ target: "surface", multiSelect: false, shift: true }), "select");
  });
});

describe("resolveFileClick from the element under the pointer", () => {
  it("opens when the pointer is on the name, including text inside the name button", () => {
    assert.equal(click(name), "open");
    assert.equal(click(nameText), "open");
  });

  it("opens when the pointer is on card or row blank outside the glyph", () => {
    assert.equal(click(thumbnail), "open");
    assert.equal(click(well), "open");
    assert.equal(click(rowBlank), "open");
    assert.equal(click(card), "open");
  });

  it("selects when the pointer is on the glyph or the retention badge", () => {
    assert.equal(click(glyph), "select");
    assert.equal(click(glyphChild), "select");
    assert.equal(click(badge), "select");
  });

  it("ignores the menu trigger so it neither opens nor selects", () => {
    assert.equal(click(menu), "ignore");
    assert.equal(click(menuIcon), "ignore");
  });

  it("selects name and blank clicks while multi-select is active", () => {
    assert.equal(click(nameText, { multiSelect: true }), "select");
    assert.equal(click(thumbnail, { multiSelect: true }), "select");
    assert.equal(click(rowBlank, { multiSelect: true }), "select");
  });

  it("selects every zone on a deleted item", () => {
    assert.equal(click(nameText, { deleted: true }), "select");
    assert.equal(click(thumbnail, { deleted: true }), "select");
  });

  it("selects a shift-click on the name or blank so range select still receives the event", () => {
    assert.equal(click(nameText, { shift: true }), "select");
    assert.equal(click(rowBlank, { shift: true }), "select");
  });
});

describe("file item templates", () => {
  for (const component of ["File", "MountFile"]) {
    const source = readFileSync(new URL(`../components/${component}.vue`, import.meta.url), "utf8");

    it(`${component} resolves icon, name and blank from the clicked element`, () => {
      assert.match(source, /resolveFileClick\(event\.target/);
      assert.doesNotMatch(source, /onCardClick\(\$event,\s*'icon'\)/);
      assert.doesNotMatch(source, /onCardClick\('icon'\)/);
      assert.match(source, /data-file-card[\s\S]*?@click\.stop="onCardClick"/);
      assert.match(source, /<button[^>]*data-file-select[^>]*:aria-pressed="selected"[\s\S]*?@click\.stop="onCardClick"/);
      assert.match(source, /<button[^>]*data-file-name[^>]*@click\.stop="onCardClick"/);
      const selectButton = source.match(/<button[\s\S]*?data-file-select[\s\S]*?<\/button>/);
      assert.ok(selectButton);
      assert.doesNotMatch(selectButton[0], /h-16 w-full/);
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
