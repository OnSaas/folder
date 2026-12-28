import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ASIDE_CLOSED,
  ASIDE_OPEN,
  buildAsideGroups,
  defaultAsideOpen,
  isAsideItemActive,
  parseAsidePreference,
  resolveAsideOpen,
  selectAsideMounts,
} from "./aside";
import type { AsideLabels, AsideMount } from "./aside";

describe("aside preferences", () => {
  it("parses the persisted values", () => {
    assert.equal(parseAsidePreference(ASIDE_OPEN), true);
    assert.equal(parseAsidePreference(ASIDE_CLOSED), false);
  });

  it("treats missing and malformed values as absent", () => {
    for (const raw of [null, undefined, "", "true", "false", "Closed", "{}"]) {
      assert.equal(parseAsidePreference(raw), null);
    }
  });

  it("defaults to open on desktop and closed on mobile", () => {
    assert.equal(defaultAsideOpen(true), true);
    assert.equal(defaultAsideOpen(false), false);
  });

  it("uses the stored preference over the viewport default", () => {
    assert.equal(resolveAsideOpen(ASIDE_OPEN, false), true);
    assert.equal(resolveAsideOpen(ASIDE_CLOSED, true), false);
  });

  it("falls back to the viewport default when the stored value is invalid", () => {
    assert.equal(resolveAsideOpen("garbage", true), true);
    assert.equal(resolveAsideOpen("garbage", false), false);
    assert.equal(resolveAsideOpen(null, true), true);
    assert.equal(resolveAsideOpen(null, false), false);
  });

  it("highlights settings on every in-page settings hash", () => {
    for (const hash of ["", "#general", "#retention", "#autoclean", "#backup", "#sync-defaults"]) {
      assert.equal(isAsideItemActive("/settings#general", "/settings", hash), true);
      assert.equal(isAsideItemActive("/sync", "/settings", hash), false);
      assert.equal(isAsideItemActive("/", "/settings", hash), false);
    }
  });

  it("does not highlight settings on the WebDAV and storage pages", () => {
    for (const path of ["/storage", "/webdav-settings"]) {
      assert.equal(isAsideItemActive("/settings#general", path, ""), false);
      assert.equal(isAsideItemActive("/sync", path, ""), false);
      assert.equal(isAsideItemActive("/trash", path, ""), false);
    }
  });

  it("matches storage and WebDAV pages without crossing into each other", () => {
    assert.equal(isAsideItemActive("/storage", "/storage", ""), true);
    assert.equal(isAsideItemActive("/storage", "/storage/", ""), true);
    assert.equal(isAsideItemActive("/storage", "/webdav-settings", ""), false);
    assert.equal(isAsideItemActive("/storage", "/settings", ""), false);
    assert.equal(isAsideItemActive("/webdav-settings", "/webdav-settings", ""), true);
    assert.equal(isAsideItemActive("/webdav-settings", "/storage", ""), false);
    assert.equal(isAsideItemActive("/webdav-settings", "/webdav", ""), false);
  });

  it("matches mounted storage by prefix without crossing names", () => {
    assert.equal(isAsideItemActive("/mount/b2/", "/mount/b2", ""), true);
    assert.equal(isAsideItemActive("/mount/b2/", "/mount/b2/docs", ""), true);
    assert.equal(isAsideItemActive("/mount/b2/", "/mount/b2-backup", ""), false);
    assert.equal(isAsideItemActive("/mount/b2/", "/", ""), false);
    assert.equal(isAsideItemActive("/", "/mount/b2", ""), false);
  });

  it("matches file and sync routes exactly", () => {
    assert.equal(isAsideItemActive("/", "/", ""), true);
    assert.equal(isAsideItemActive("/", "/recent", ""), false);
    assert.equal(isAsideItemActive("/sync", "/sync", ""), true);
    assert.equal(isAsideItemActive("/sync", "/transfers", ""), false);
  });
});

const labels: AsideLabels = {
  home: "Home",
  recent: "Recent",
  favorites: "Favorites",
  sync: "Sync",
  webdav: "WebDAV",
  storageManage: "Storage management",
  trash: "Trash",
  settings: "Settings",
  readOnly: "Read only",
};

const mount = (mountPath: string, name = mountPath): AsideMount => ({
  mountPath,
  name,
  status: "ok",
  readOnly: false,
});

describe("aside layout", () => {
  const source = readFileSync(new URL("../components/App/Aside.vue", import.meta.url), "utf8");

  it("scrolls the aside instead of compressing groups under usage", () => {
    assert.match(source, /id="app-aside"[\s\S]*?overflow-y-auto/);
    assert.doesNotMatch(source, /\bmin-h-0\s+flex-1\s+flex-col\b/);
    assert.match(source, /<nav class="flex flex-1 flex-col gap-6">/);
    assert.match(source, /v-for="group in groups"[^>]*class="flex shrink-0 flex-col"/);
    assert.match(source, /class="mt-3 shrink-0 border-t border-default pt-3"/);
  });
});

describe("aside groups", () => {
  it("orders the four groups and their items", () => {
    const groups = buildAsideGroups(labels, [mount("b2", "Backblaze")]);
    assert.deepEqual(
      groups.map((group) => group.key),
      ["places", "storage", "library", "system"]
    );
    assert.deepEqual(
      groups[0]!.items.map((item) => item.to),
      ["/", "/recent", "/favorites"]
    );
    assert.deepEqual(
      groups[2]!.items.map((item) => item.to),
      ["/sync", "/webdav-settings", "/storage"]
    );
    assert.deepEqual(
      groups[3]!.items.map((item) => item.to),
      ["/trash", "/settings#general"]
    );
  });

  it("labels and icons the new destinations", () => {
    const library = buildAsideGroups(labels, []).find((group) => group.key === "library")!;
    const webdav = library.items.find((item) => item.to === "/webdav-settings")!;
    const storage = library.items.find((item) => item.to === "/storage")!;
    assert.equal(webdav.label, "WebDAV");
    assert.equal(webdav.icon, "lucide:plug");
    assert.equal(storage.label, "Storage management");
    assert.equal(storage.icon, "lucide:database");
  });

  it("drops the storage group when nothing is mounted", () => {
    const groups = buildAsideGroups(labels, []);
    assert.deepEqual(
      groups.map((group) => group.key),
      ["places", "library", "system"]
    );
  });

  it("keeps mount order and passes display names through", () => {
    const groups = buildAsideGroups(
      labels,
      [mount("b2", "Backblaze B2"), { ...mount("r2"), type: "r2" }],
      (name) => `· ${name}`
    );
    const storage = groups.find((group) => group.key === "storage")!;
    assert.deepEqual(
      storage.items.map((item) => item.to),
      ["/mount/b2/", "/mount/r2/"]
    );
    assert.equal(storage.items[0]!.label, "· Backblaze B2");
    assert.equal(storage.items[0]!.icon, "lucide:hard-drive");
    assert.equal(storage.items[1]!.label, "· r2");
    assert.equal(storage.items[1]!.icon, "lucide:server");
  });
});

describe("selectAsideMounts", () => {
  const storage = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    mountPath: id,
    name: id,
    type: "s3",
    enabled: true,
    ...overrides,
  });

  it("shows external storages by default and when the field is missing", () => {
    const selected = selectAsideMounts([
      storage("b2"),
      storage("legacy", { showInSidebar: undefined }),
      storage("shown", { showInSidebar: true }),
    ]);
    assert.deepEqual(selected.map((item) => item.id), ["b2", "legacy", "shown"]);
  });

  it("filters hidden, disabled and primary storages", () => {
    const selected = selectAsideMounts([
      storage("primary", { mountPath: "primary" }),
      storage("hidden", { showInSidebar: false }),
      storage("off", { enabled: false }),
      storage("visible"),
    ]);
    assert.deepEqual(selected.map((item) => item.id), ["visible"]);
  });

  it("drops the storage group when every mount is hidden", () => {
    const selected = selectAsideMounts([storage("hidden", { showInSidebar: false })]);
    const groups = buildAsideGroups(labels, selected);
    assert.deepEqual(
      groups.map((group) => group.key),
      ["places", "library", "system"]
    );
  });
});
