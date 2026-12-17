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
const upper = new ClickNode({ "data-file-upper": "" }, card);
const thumbnail = new ClickNode({}, upper);
const glyph = new ClickNode({ "data-file-select": "" }, upper);
const glyphChild = new ClickNode({}, glyph);
const badge = new ClickNode({ "data-file-select": "", "data-retention-badge": "" }, upper);
const lower = new ClickNode({ "data-file-lower": "" }, card);
const name = new ClickNode({ "data-file-name": "" }, lower);
const nameText = new ClickNode({}, name);
const lowerBlank = new ClickNode({}, lower);
const cardBlank = new ClickNode({}, card);
const menu = new ClickNode({ "data-file-menu": "" }, lower);
const menuIcon = new ClickNode({}, menu);

const click = (
  target: ClickNode,
  options: { dir?: "row" | "col"; multiSelect?: boolean; deleted?: boolean; shift?: boolean } = {}
) => resolveFileClick(target as unknown as EventTarget, {
  dir: options.dir ?? "row",
  multiSelect: options.multiSelect ?? false,
  deleted: options.deleted,
  shift: options.shift,
});

describe("fileClickAction", () => {
  it("opens from the name or surrounding surface in list mode", () => {
    assert.equal(fileClickAction({ target: "surface", multiSelect: false }), "open");
  });

  it("selects from the icon in list mode", () => {
    assert.equal(fileClickAction({ target: "icon", multiSelect: false }), "select");
  });

  it("toggles selection while multi-select is active in list mode", () => {
    assert.equal(fileClickAction({ target: "surface", multiSelect: true }), "select");
    assert.equal(fileClickAction({ target: "icon", multiSelect: true }), "select");
  });

  it("keeps deleted list items in selection mode", () => {
    assert.equal(fileClickAction({ multiSelect: false, deleted: true }), "select");
  });

  it("keeps shift-range clicks in the list select branch", () => {
    assert.equal(fileClickAction({ target: "surface", multiSelect: false, shift: true }), "select");
  });

  it("opens the grid upper zone and selects the grid lower zone", () => {
    assert.equal(fileClickAction({ dir: "col", target: "upper", multiSelect: false }), "open");
    assert.equal(fileClickAction({ dir: "col", target: "lower", multiSelect: false }), "select");
  });

  it("keeps grid upper open and lower select while multi-select is active", () => {
    assert.equal(fileClickAction({ dir: "col", target: "upper", multiSelect: true }), "open");
    assert.equal(fileClickAction({ dir: "col", target: "lower", multiSelect: true }), "select");
  });

  it("keeps grid zones in trash and read-only grids", () => {
    assert.equal(fileClickAction({ dir: "col", target: "upper", multiSelect: false, deleted: true }), "open");
    assert.equal(fileClickAction({ dir: "col", target: "lower", multiSelect: false, deleted: true }), "select");
  });
});

describe("resolveFileClick list mode (no regression)", () => {
  it("opens when the pointer is on the name, including text inside the name button", () => {
    assert.equal(click(name), "open");
    assert.equal(click(nameText), "open");
  });

  it("opens when the pointer is on row blank outside the glyph", () => {
    assert.equal(click(thumbnail), "open");
    assert.equal(click(upper), "open");
    assert.equal(click(cardBlank), "open");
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
    assert.equal(click(cardBlank, { multiSelect: true }), "select");
  });

  it("selects every zone on a deleted item", () => {
    assert.equal(click(nameText, { deleted: true }), "select");
    assert.equal(click(thumbnail, { deleted: true }), "select");
  });

  it("selects a shift-click on the name or blank so range select still receives the event", () => {
    assert.equal(click(nameText, { shift: true }), "select");
    assert.equal(click(cardBlank, { shift: true }), "select");
  });
});

describe("resolveFileClick grid mode", () => {
  it("opens from the upper icon, thumbnail and upper blank", () => {
    assert.equal(click(thumbnail, { dir: "col" }), "open");
    assert.equal(click(upper, { dir: "col" }), "open");
    assert.equal(click(glyph, { dir: "col" }), "open");
    assert.equal(click(glyphChild, { dir: "col" }), "open");
  });

  it("opens from the retention badge because it sits in the upper zone", () => {
    assert.equal(click(badge, { dir: "col" }), "open");
  });

  it("selects from the name, name text, lower blank and card edge", () => {
    assert.equal(click(name, { dir: "col" }), "select");
    assert.equal(click(nameText, { dir: "col" }), "select");
    assert.equal(click(lower, { dir: "col" }), "select");
    assert.equal(click(lowerBlank, { dir: "col" }), "select");
    assert.equal(click(card, { dir: "col" }), "select");
  });

  it("ignores the menu trigger in the grid footer", () => {
    assert.equal(click(menu, { dir: "col" }), "ignore");
    assert.equal(click(menuIcon, { dir: "col" }), "ignore");
  });

  it("keeps upper open and lower select in multi-select mode", () => {
    assert.equal(click(thumbnail, { dir: "col", multiSelect: true }), "open");
    assert.equal(click(glyph, { dir: "col", multiSelect: true }), "open");
    assert.equal(click(badge, { dir: "col", multiSelect: true }), "open");
    assert.equal(click(nameText, { dir: "col", multiSelect: true }), "select");
    assert.equal(click(lowerBlank, { dir: "col", multiSelect: true }), "select");
  });

  it("keeps upper open and lower select on deleted grid cards", () => {
    assert.equal(click(thumbnail, { dir: "col", deleted: true }), "open");
    assert.equal(click(glyph, { dir: "col", deleted: true }), "open");
    assert.equal(click(nameText, { dir: "col", deleted: true }), "select");
    assert.equal(click(lowerBlank, { dir: "col", deleted: true }), "select");
  });

  it("keeps shift-clicks in the grid select branch", () => {
    assert.equal(click(nameText, { dir: "col", shift: true }), "select");
    assert.equal(click(lowerBlank, { dir: "col", shift: true }), "select");
  });
});

describe("file item templates", () => {
  for (const component of ["File", "MountFile"]) {
    const source = readFileSync(new URL(`../components/${component}.vue`, import.meta.url), "utf8");

    it(`${component} resolves zones from the clicked element with the active layout`, () => {
      assert.match(source, /resolveFileClick\(event\.target,\s*\{\s*dir/);
      assert.doesNotMatch(source, /onCardClick\(\$event,\s*'icon'\)/);
      assert.doesNotMatch(source, /onCardClick\('icon'\)/);
      assert.match(source, /data-file-upper[\s\S]*?data-file-select[\s\S]*?<\/button>/);
      assert.match(source, /data-file-lower[\s\S]*?data-file-name[\s\S]*?<\/button>/);
      assert.match(source, /data-file-card[\s\S]*?@click\.stop="onCardClick"/);
      assert.match(source, /<button[^>]*data-file-select[^>]*@click\.stop="onCardClick"/);
      assert.match(source, /<button[^>]*data-file-name[^>]*@click\.stop="onCardClick"/);
      const selectButton = source.match(/<button[\s\S]*?data-file-select[\s\S]*?<\/button>/);
      assert.ok(selectButton);
      assert.doesNotMatch(selectButton[0], /h-16 w-full/);
    });

    it(`${component} labels grid upper as open and grid name as select`, () => {
      assert.match(source, /dir === 'col' \? 'file\.open' : 'file\.select'/);
      assert.match(source, /:aria-pressed="dir === 'col' \? undefined : selected"/);
      assert.match(source, /dir === 'col' \? `\$\{t\(selected \? 'file\.deselect' : 'file\.select'\)\}/);
      assert.match(source, /:aria-pressed="dir === 'col' \? selected : undefined"/);
    });

    it(`${component} keeps its card layers inside a local stacking context`, () => {
      assert.match(source, /:class="\[\s*'[^']*\bisolate\b/);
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
