import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { computed, effectScope, ref, watchEffect } from "vue";
import { useViewMode } from "../composables/useViewMode";
import { DEFAULT_VIEW_MODE, isViewMode, normalizeViewMode, viewModeDir } from "./view-mode";

describe("normalizeViewMode", () => {
  it("keeps the two supported layouts", () => {
    assert.equal(normalizeViewMode("list"), "list");
    assert.equal(normalizeViewMode("grid"), "grid");
  });

  it("maps the retired table layout to list", () => {
    assert.equal(normalizeViewMode("table"), "list");
  });

  it("maps the retired compact grid layout to grid", () => {
    assert.equal(normalizeViewMode("grid-compact"), "grid");
  });

  it("falls back to the default for empty values", () => {
    assert.equal(normalizeViewMode(""), "grid");
    assert.equal(normalizeViewMode("   "), "grid");
    assert.equal(normalizeViewMode(undefined), "grid");
    assert.equal(normalizeViewMode(null), "grid");
  });

  it("falls back to the default for unknown values", () => {
    assert.equal(normalizeViewMode("tiles"), "grid");
    assert.equal(normalizeViewMode("LIST!"), "grid");
    assert.equal(normalizeViewMode(42), "grid");
    assert.equal(normalizeViewMode({ value: "list" }), "grid");
  });

  it("tolerates casing and padding", () => {
    assert.equal(normalizeViewMode(" List "), "list");
    assert.equal(normalizeViewMode("GRID"), "grid");
  });

  it("exposes the default as a supported layout", () => {
    assert.equal(DEFAULT_VIEW_MODE, "grid");
    assert.ok(isViewMode(DEFAULT_VIEW_MODE));
    assert.equal(isViewMode("table"), false);
  });
});

describe("viewModeDir", () => {
  it("renders rows only for list", () => {
    assert.equal(viewModeDir("list"), "row");
    assert.equal(viewModeDir("table"), "row");
    assert.equal(viewModeDir("grid"), "col");
    assert.equal(viewModeDir("grid-compact"), "col");
    assert.equal(viewModeDir(undefined), "col");
  });
});

describe("view mode consumers", () => {
  const files = readFileSync(new URL("../components/App/Files.vue", import.meta.url), "utf8");
  const mount = readFileSync(new URL("../pages/mount/[...slug].vue", import.meta.url), "utf8");
  const view = readFileSync(new URL("../components/App/View.vue", import.meta.url), "utf8");

  it("read and write the shared cookie through useViewMode", () => {
    for (const source of [files, mount]) {
      assert.match(source, /useViewMode\(\)/);
      assert.doesNotMatch(source, /grid-compact/);
      assert.doesNotMatch(source, /"table"/);
    }
  });

  it("keeps only list and grid in the view container", () => {
    assert.match(view, /list:/);
    assert.match(view, /grid:/);
    assert.doesNotMatch(view, /grid-compact/);
    assert.doesNotMatch(view, /table:/);
  });

  it("gives the grid responsive columns based on the content width", () => {
    assert.match(view, /grid: "[^"]*grid-cols-2[^"]*@min-\[29rem\]\/content:grid-cols-3[^"]*@min-\[43rem\]\/content:grid-cols-4[^"]*@min-\[57rem\]\/content:grid-cols-5[^"]*@min-\[71rem\]\/content:grid-cols-6/);
  });
});

it("lets shared layout controls update the normalized cookie", (t) => {
  const cookie = ref("table");
  Object.assign(globalThis, {
    computed,
    watchEffect,
    DEFAULT_VIEW_MODE,
    normalizeViewMode,
    useCookie: () => cookie,
  });
  const scope = effectScope();
  t.after(() => scope.stop());
  const view = scope.run(useViewMode)!;

  assert.equal(view.value, "list");
  assert.equal(cookie.value, "list");
  view.value = "grid";
  assert.equal(view.value, "grid");
  assert.equal(cookie.value, "grid");
});
