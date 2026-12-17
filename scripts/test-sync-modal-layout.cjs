/*
 * Run against a local Nuxt dev server with Playwright available on NODE_PATH.
 * Optional: SYNC_MODAL_SHOTS writes screenshots, CHROMIUM_PATH selects a browser.
 */
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium, expect } = require("@playwright/test");
const lucide = require("@iconify-json/lucide/icons.json");
const en = require("../i18n/locales/en.json");
const zh = require("../i18n/locales/zh-CN.json");

const origin = new URL(process.env.SYNC_MODAL_ORIGIN || "http://127.0.0.1:8894");
assert.equal(origin.hostname, "127.0.0.1");
const shots = process.env.SYNC_MODAL_SHOTS;
const fixture = {
  id: "local-fixture",
  name: "Nodewarden → OneDrive",
  enabled: false,
  sourceStorageId: "primary",
  sourcePrefix: "nodewarden",
  sourceFolders: [],
  targetStorageId: "backup",
  targetPrefix: "Folder",
  mode: "incremental",
  deletePolicy: "keep",
  conflict: "newer",
  includes: ["*"],
  excludes: [".DS_Store", "*.tmp"],
  schedule: { kind: "manual" },
};
const storages = [
  { id: "primary", name: "System", enabled: true },
  { id: "backup", name: "OneDrive", mountPath: "local-backup", enabled: true },
];

async function check(browser, width, height, language, messages) {
  const { common, operations, settings } = messages;
  const context = await browser.newContext({
    viewport: { width, height },
    locale: language,
    colorScheme: "light",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  let saved;
  try {
    await context.addCookies([{ name: "folder_locale", value: language, url: origin.href }]);
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin.origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      if (url.pathname === "/api/_nuxt_icon/lucide.json") {
        const requested = (url.searchParams.get("icons") ?? "").split(",");
        const icons = Object.fromEntries(requested.filter(name => lucide.icons[name]).map(name => [name, lucide.icons[name]]));
        return route.fulfill({ json: { prefix: lucide.prefix, width: lucide.width, height: lucide.height, icons } });
      }
      const method = route.request().method();
      if (method === "PUT" && url.pathname === `/api/sync/jobs/${fixture.id}`) {
        saved = route.request().postDataJSON();
        return route.fulfill({ json: { ...fixture, ...saved } });
      }
      if (method !== "GET") return route.abort();
      const fixtures = {
        "/api/_auth/session": { user: { name: "Local fixture" } },
        "/api/storages": storages,
        "/api/sync/jobs": [{ ...fixture, ...saved }],
        "/api/user/sync-defaults": {
          mode: fixture.mode,
          deletePolicy: fixture.deletePolicy,
          conflict: fixture.conflict,
          excludes: fixture.excludes.join(", "),
          scheduleKind: fixture.schedule.kind,
          everyMinutes: 60,
          cronExpr: "0 3 * * *",
          tz: "UTC",
        },
        "/api/sync/source-folders": { folders: ["nodewarden/snapshots"] },
        "/api/transfers": [],
        "/api/transfers/activity": [],
      };
      return route.fulfill({ json: fixtures[url.pathname] ?? {} });
    });
    await page.goto(new URL("/sync", origin).href);
    await page.getByRole("button", { name: operations.actions, exact: true }).click();
    await page.getByRole("menuitem", { name: operations.edit, exact: true }).click();

    const dialog = page.getByRole("dialog", { name: operations.edit, exact: true });
    const source = dialog.getByRole("group", { name: operations.source, exact: true });
    const destination = dialog.getByRole("group", { name: operations.destination, exact: true });
    const arrow = dialog.locator('svg.rotate-90');
    const storage = source.getByRole("combobox", { name: operations.sourceStorage, exact: true });
    await expect(storage).toHaveText("System");
    await expect(destination.getByRole("combobox", { name: operations.targetStorage, exact: true })).toHaveText("OneDrive");
    await expect(source.getByRole("button", { name: operations.chooseSourceFolder.replace("{path}", "/nodewarden") })).toHaveAttribute("title", "/nodewarden");
    await expect(destination.getByRole("button", { name: operations.chooseTargetFolder.replace("{path}", "/Folder") })).toHaveAttribute("title", "/Folder");
    const mode = dialog.getByRole("combobox", { name: operations.mode, exact: true });
    const schedule = dialog.getByRole("combobox", { name: operations.schedule, exact: true });
    await expect(mode).toHaveAttribute("title", operations.mode);
    await expect(mode.locator('span:first-child > svg > *').first()).toBeVisible();
    await expect(schedule).toHaveAttribute("title", operations.schedule);
    await expect(schedule.locator('span:first-child > svg > *').first()).toBeVisible();
    await expect(arrow.locator("> *").first()).toBeVisible();
    await expect(dialog).toHaveCSS("background-color", "rgb(250, 249, 246)");
    await expect(dialog.getByRole("textbox", { name: operations.name })).toHaveAttribute("aria-invalid", "false");
    await expect(arrow.locator("..")).toHaveAttribute("aria-hidden", "true");
    const [left, right, direction, sheet] = await Promise.all(
      [source, destination, arrow, dialog].map(element => element.boundingBox()),
    );
    assert.ok(sheet.x >= 0 && sheet.x + sheet.width <= width);
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.ok(await dialog.locator("form").evaluate(el => el.scrollWidth <= el.clientWidth));
    if (width < 640) {
      assert.ok(left.y + left.height <= direction.y && direction.y + direction.height <= right.y);
      assert.ok(Math.abs(left.x - right.x) < 1);
      assert.ok(Math.abs(height - sheet.y - sheet.height - 12) < 2);
      await expect(arrow).toHaveCSS("rotate", "90deg");
    } else {
      assert.ok(left.x + left.width <= direction.x && direction.x + direction.width <= right.x);
      assert.ok(Math.abs(left.y - right.y) < 1);
      await expect(arrow).toHaveCSS("rotate", "0deg");
    }

    if (shots && language === "zh-CN") {
      await page.screenshot({
        path: path.join(shots, `edit-${width}.png`),
        animations: "disabled",
        style: "nuxt-devtools-frame { display: none !important; }",
      });
    }

    await mode.click();
    const listbox = page.getByRole("listbox");
    await expect(listbox).toHaveAttribute("data-side", "bottom");
    const current = listbox.getByRole("option", { name: settings.syncIncremental, exact: true });
    const check = current.locator('svg');
    await expect(check).toBeVisible();
    const [optionBox, checkBox] = await Promise.all([current.boundingBox(), check.boundingBox()]);
    assert.ok(checkBox.x + checkBox.width / 2 > optionBox.x + optionBox.width / 2);
    await current.click();

    const scope = dialog.getByRole("radio", { name: operations.selectedFolders });
    await scope.click();
    const save = dialog.getByRole("button", { name: common.save, exact: true });
    await expect(save).toBeDisabled();
    await dialog.getByRole("checkbox", {
      name: operations.selectFolder.replace("{path}", "nodewarden/snapshots"),
    }).check();
    await expect(save).toBeEnabled();
    await dialog.getByText(operations.advanced, { exact: true }).click();
    await expect(dialog.getByRole("combobox", { name: operations.deletePolicy })).toBeVisible();

    await schedule.click();
    await page.getByRole("option", { name: settings.syncInterval, exact: true }).click();
    await expect(dialog.getByRole("spinbutton", { name: settings.syncEveryMinutes })).toBeVisible();
    await save.click();
    await expect(dialog).toBeHidden();
    assert.deepEqual(saved.sourceFolders, ["nodewarden/snapshots"]);
    assert.equal(saved.sourcePrefix, fixture.sourcePrefix);
    assert.equal(saved.targetPrefix, fixture.targetPrefix);
    assert.deepEqual(saved.schedule, { kind: "interval", everyMinutes: 60 });
    await page.getByRole("button", { name: common.new, exact: true }).click();
    const create = page.getByRole("dialog", { name: operations.addSync, exact: true });
    const name = create.getByRole("textbox", { name: operations.name, exact: true });
    await expect(name).toHaveValue(operations.generatedName.replace("{number}", "2"));
    await name.fill("Local test");
    await expect(name).toHaveValue("Local test");
    await expect(create.getByRole("button", { name: common.save, exact: true })).toBeDisabled();
    await create.getByRole("button", { name: common.cancel, exact: true }).click();
    await expect(create).toBeHidden();
    console.log(`Sync modal passed at ${width} × ${height} (${language})`);
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    await check(browser, 1280, 900, "zh-CN", zh);
    await check(browser, 390, 844, "zh-CN", zh);
    await check(browser, 375, 700, "en", en);
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
