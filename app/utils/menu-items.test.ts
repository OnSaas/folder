import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hasSubmenuItems, normalizeMenuItems, reserveSubmenuSpace } from "./menu-items";

const position = {
  collisionPadding: { top: 64, right: 8, bottom: 80, left: 8 },
  prioritizePosition: true,
  sticky: "always" as const,
};

describe("normalizeMenuItems", () => {
  it("injects downward right-aligned content on submenu items", () => {
    const items = [[
      {
        label: "theme",
        children: [{ label: "light" }, { label: "dark" }],
      },
    ]];
    const result = normalizeMenuItems(items, position) as any;
    const theme = result[0][0];
    assert.deepEqual(theme.content, {
      side: "bottom",
      align: "end",
      sideOffset: 4,
      alignOffset: 0,
      ...position,
    });
    assert.equal(theme.children[0].content, undefined);
  });

  it("respects explicit item content on submenu items", () => {
    const custom = { side: "right", align: "start", sideOffset: 12 };
    const items = [[{ label: "theme", children: [{ label: "light" }], content: custom }]];
    const result = normalizeMenuItems(items, position) as any;
    assert.equal(result[0][0].content, custom);
  });

  it("converts checked items without type to checkbox", () => {
    const onSelect = () => {};
    const items = [[{ label: "light", checked: true, onSelect }, { label: "dark", checked: false }]];
    const result = normalizeMenuItems(items, position) as any;
    assert.equal(result[0][0].type, "checkbox");
    assert.equal(result[0][0].checked, true);
    assert.equal(result[0][0].onSelect, onSelect);
    assert.equal(result[0][1].type, "checkbox");
    assert.equal(result[0][1].checked, false);
  });

  it("keeps an explicit type and ignores non-boolean checked", () => {
    const items = [[
      { label: "custom", type: "custom", checked: true },
      { label: "flag", checked: "yes" },
    ]];
    const result = normalizeMenuItems(items, position) as any;
    assert.equal(result[0][0].type, "custom");
    assert.equal(result[0][1].type, undefined);
  });

  it("normalizes nested submenu children recursively", () => {
    const items = [[
      {
        label: "theme",
        children: [
          {
            label: "more",
            children: [{ label: "nested", checked: true }],
          },
        ],
      },
    ]];
    const result = normalizeMenuItems(items, position) as any;
    const outer = result[0][0];
    const inner = outer.children[0];
    assert.equal(outer.content.side, "bottom");
    assert.equal(inner.content.align, "end");
    assert.equal(inner.content.collisionPadding.bottom, 80);
    assert.equal(inner.children[0].type, "checkbox");
  });

  it("does not mutate the input items", () => {
    const items = [[{ label: "light", checked: true }]];
    const snapshot = JSON.parse(JSON.stringify(items));
    normalizeMenuItems(items, position);
    assert.deepEqual(items, snapshot);
  });

  it("detects submenu items recursively", () => {
    assert.equal(hasSubmenuItems([[{ label: "plain" }]]), false);
    assert.equal(hasSubmenuItems([[{ label: "sync", children: [{ label: "child" }] }]]), true);
  });

  it("reserves bottom collision space for menus with submenus", () => {
    const items = [[{ label: "sync", children: [{ label: "child" }] }]];
    const content = { ...position, side: "bottom", align: "end" };
    const reserved = reserveSubmenuSpace(content, items, 112);
    assert.equal(reserved.collisionPadding.bottom, 80 + 112);
    assert.equal(reserved.collisionPadding.top, 64);
    assert.equal(reserveSubmenuSpace(content, [[{ label: "plain" }]], 112), content);
  });
});

describe("compact menu styling and header gear menu", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

  it("defines shared content-width and balanced row-spacing rules in app.config.ts and main.css", () => {
    const appConfig = read("../app.config.ts");
    assert.match(appConfig, /select:\s*\{[\s\S]*?content:\s*"folder-select-panel w-max min-w-0"/);
    assert.match(appConfig, /dropdownMenu:\s*\{[\s\S]*?content:\s*"w-max min-w-0"/);
    assert.match(appConfig, /contextMenu:\s*\{[\s\S]*?content:\s*"w-max min-w-0"/);
    assert.match(appConfig, /itemTrailing:\s*"ms-auto inline-flex gap-1\.5 items-center empty:hidden"/);
    assert.equal((appConfig.match(/group:\s*"px-1 py-1\.5 isolate"/g) ?? []).length, 3);
    assert.equal((appConfig.match(/item:\s*"px-2 py-2 text-sm gap-2"/g) ?? []).length, 3);
    assert.equal((appConfig.match(/item:\s*"px-2 py-1\.5 text-xs gap-1\.5"/g) ?? []).length, 3);

    const css = read("../assets/css/main.css");
    assert.match(
      css,
      /\[role="menuitem"\],\s*\[role="menuitemcheckbox"\],\s*\[role="menuitemradio"\],\s*\[role="option"\]\s*\{\s*min-width:\s*2\.75rem;\s*min-height:\s*2\.75rem;\s*\}/
    );
    assert.match(css, /button:not\(\[role="switch"\]\)[^\{]*:not\(\[role="menuitem"\]\)/);
    assert.match(read("../components/AppContextMenuContent.vue"), /\bmin-h-9 min-w-9\b/);
  });

  it("removes hardcoded wide menu widths and unifies dropdown wrappers", () => {
    assert.doesNotMatch(read("../components/AppContextMenu.vue"), /\bw-64\b/);
    assert.doesNotMatch(read("../components/FileMenu.vue"), /\bsize="xl"/);
    assert.doesNotMatch(read("../components/ProfileMenu.vue"), /\bw-52\b/);
    assert.doesNotMatch(read("../components/NewFile.vue"), /\bw-48\b/);
    assert.match(read("../components/Filter.vue"), /gap-2\.5 p-3/);
    assert.match(read("../components/WebhookSettings.vue"), /<AppDropdownMenu\b/);
    assert.doesNotMatch(read("../components/WebhookSettings.vue"), /<UDropdownMenu\b/);
    assert.match(read("../components/TelegramSettings.vue"), /<AppDropdownMenu\b/);
    assert.doesNotMatch(read("../components/TelegramSettings.vue"), /<UDropdownMenu\b/);
  });

  it("uses gear trigger icon and distinct submenu icons in ProfileMenu", () => {
    const profileMenu = read("../components/ProfileMenu.vue");
    assert.match(profileMenu, /icon="lucide:settings"/);
    assert.doesNotMatch(profileMenu, /icon="lucide:user"/);
    assert.match(profileMenu, /icon:\s*"i-lucide-sliders-horizontal"/);
    assert.match(profileMenu, /icon:\s*"i-lucide-globe"/);
    assert.match(profileMenu, /icon:\s*"i-lucide-sun-moon"/);
    assert.match(profileMenu, /icon:\s*"i-lucide-sun"/);
    assert.match(profileMenu, /icon:\s*"i-lucide-moon"/);
    assert.match(profileMenu, /icon:\s*"i-lucide-monitor"/);
    assert.match(profileMenu, /icon:\s*"i-lucide-log-out"/);
  });
});
