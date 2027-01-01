/* Run against local Nuxt with Playwright on NODE_PATH and CHROMIUM_PATH set if needed. */
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");
const { expect } = require("@playwright/test");
const lucide = require("@iconify-json/lucide/icons.json");

const origin = new URL(process.env.FINTRACK_ORIGIN || "http://127.0.0.1:8896");
assert.equal(origin.hostname, "127.0.0.1");
const phase = process.argv[2];
assert.ok(["before", "after"].includes(phase));
const out = path.resolve("shots-fintrack", phase);
const date = "2026-12-24T12:00:00Z";
const files = [
  { name: "Projects", type: "folder", count: 3 },
  { name: "Invoices", type: "folder", count: 0 },
  { name: "Notes.txt", type: "text/plain", size: 2048 },
  { name: "Budget.csv", type: "text/csv", size: 16384 },
].map((file, index) => ({
  ...file, id: String(index + 1), path: file.name, contentType: file.type === "folder" ? "" : file.type,
  bucketName: "fixture", updatedAt: date, createdAt: date,
}));
const fixtures = {
  "/api/_auth/session": { user: { name: "Local fixture" } },
  "/api/retention": [],
  "/api/bucket": { name: "Fixture", size: 5400000000 },
  "/api/sync/jobs": [],
  "/api/transfers": [],
  "/api/transfers/activity": [],
  "/api/user/dav": { username: "fixture", credentials: [] },
  "/api/mounts/archive/list": {
    items: [{ id: "mounted", name: "Backups", type: "folder", path: "Backups", storageId: "archive" }],
  },
  "/api/storages": [{ id: "archive", name: "Archive", mountPath: "archive", type: "s3", enabled: true, status: "ok" }],
  "/api/files/list/root": { data: files },
  "/api/files/list/1": { data: [] },
  "/api/files/location": { file: files[0] },
  "/api/settings/webhooks": { webhooks: [] },
  "/api/user/mcp-keys": { keys: [] },
};

async function measure(locator) {
  const bounds = await locator.boundingBox();
  assert.ok(bounds);
  return bounds;
}

async function check(browser, width, height, mobile) {
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: mobile, isMobile: mobile,
    locale: "en-US", colorScheme: "light", reducedMotion: "reduce", serviceWorkers: "block",
  });
  await context.addCookies([
    { name: "folder_locale", value: "en", url: origin.href },
    { name: "folder_view", value: "list", url: origin.href },
  ]);
  let releaseFiles;
  let pendingFiles = phase === "after" ? new Promise(resolve => { releaseFiles = resolve; }) : undefined;
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin.origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (route.request().method() !== "GET") return route.abort();
    if (url.pathname === "/api/_nuxt_icon/lucide.json") {
      const requested = (url.searchParams.get("icons") ?? "").split(",");
      const icons = {};
      const aliases = {};
      for (const name of requested) {
        const alias = lucide.aliases?.[name];
        if (alias) {
          aliases[name] = alias;
          icons[alias.parent] = lucide.icons[alias.parent];
        } else if (lucide.icons[name]) {
          icons[name] = lucide.icons[name];
        }
      }
      return route.fulfill({ json: { prefix: lucide.prefix, width: lucide.width, height: lucide.height, icons, aliases } });
    }
    if (url.pathname === "/api/files/list/root") await pendingFiles;
    return route.fulfill({ json: fixtures[url.pathname] ?? {} });
  });
  try {
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", error => { pageErrors.push(error); console.error(error); });
    page.setDefaultTimeout(20000);
    const shot = async (name) => {
      await page.waitForFunction(() => [...document.querySelectorAll("svg.iconify")].every(svg => svg.childElementCount));
      await page.screenshot({
        path: path.join(out, `${name}-${width}.png`),
        animations: "disabled", style: "nuxt-devtools-frame { display: none !important; }",
      });
    };
    const home = page.locator('#app-aside nav [aria-current="page"]');
    const cards = page.locator("[data-file-card]");
    await page.goto(origin.href);
    let skeleton;
    if (phase === "after") {
      const firstPlaceholder = page.locator('[aria-busy="true"] > [aria-hidden="true"]').first();
      await firstPlaceholder.waitFor();
      skeleton = await measure(firstPlaceholder);
      releaseFiles();
      pendingFiles = undefined;
    }
    await cards.nth(3).waitFor();
    if (skeleton) {
      const firstRow = await measure(cards.first());
      for (const key of ["x", "y", "width", "height"]) assert.equal(firstRow[key], skeleton[key], key);
    }
    const title = await measure(page.locator("h1"));
    await shot("files-list");
    if (mobile) await page.locator("header [data-aside-toggle]").click();
    await home.waitFor();
    const active = await measure(home);
    const radius = await home.evaluate(el => parseFloat(getComputedStyle(el).borderTopLeftRadius));
    await shot("sidebar");
    if (mobile) await page.locator("#app-aside [data-aside-toggle]").click();
    await page.getByRole("button", { name: /grid/i }).click();
    await expect(page.getByRole("button", { name: /grid/i })).toHaveAttribute("aria-pressed", "true");
    await shot("files-grid");
    const [first, second] = await Promise.all([measure(cards.nth(0)), measure(cards.nth(1))]);
    const gap = second.x - first.x - first.width;
    await page.goto(new URL("/settings", origin).href);
    await page.getByRole("heading", { level: 1 }).waitFor();
    await shot("settings");

    if (phase === "after") {
      await page.goto(origin.href);
      await cards.nth(3).waitFor();
      await page.getByRole("button", { name: /list view|^list$/i }).click();
      await cards.first().locator("[data-file-select]").click();
      await expect(cards.first().locator("[data-file-select]")).toHaveAttribute("aria-pressed", "true");
      const footer = page.locator("footer");
      await expect(footer.getByRole("button", { name: /download/i })).toBeVisible();
      assert.ok(height - ((await measure(footer)).y + (await measure(footer)).height) <= 20);
      await cards.first().locator("[data-file-select]").click();
      await expect(cards.first().locator("[data-file-select]")).toHaveAttribute("aria-pressed", "false");
      await cards.first().locator("[data-file-select]").click();
      await footer.getByRole("button", { name: /more/i }).click();
      await expect(page.getByRole("menuitem", { name: /rename/i })).toBeVisible();
      await page.goto(origin.href);
      await cards.nth(3).waitFor();
      const parentLink = page.locator("[data-parent-link]");
      await expect(parentLink).toHaveCount(0);
      await cards.first().locator("[data-file-name]").click();
      await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toHaveCount(0);
      await expect(parentLink).toHaveCount(1);
      await expect(parentLink).toBeVisible();
      await expect(parentLink).toHaveAccessibleName("Back to Home");
      await expect(parentLink).toHaveAttribute("href", "/");

      await page.goto(origin.href);
      await cards.nth(3).waitFor();
      await page.getByRole("button", { name: /grid/i }).click();
      await cards.first().locator("[data-file-name]").click();
      await expect(cards.first().locator("[data-file-name]")).toHaveAttribute("aria-pressed", "true");
      await cards.nth(1).locator("[data-file-name]").click();
      await expect(footer).toContainText("2 selected");
      await expect(footer.getByRole("button", { name: /download/i })).toBeVisible();
      await cards.first().locator("[data-file-upper] button").click();
      await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();

      await page.goto(origin.href);
      await cards.nth(3).waitFor();
      if (mobile) await page.locator("header [data-aside-toggle]").click();
      // Sidebar is flat: no collapsible group headers, mounts always visible.
      await expect(page.locator('[aria-controls^="aside-group-"]')).toHaveCount(0);
      await expect(page.locator("#app-aside").getByRole("link", { name: "Archive" })).toBeVisible();
      await page.getByRole("link", { name: "Archive", exact: true }).click();
      await expect(cards.first()).toContainText("Backups");
      await expect(parentLink).toHaveCount(0);

      await page.goto(new URL("/webdav-settings", origin).href);
      await expect(page.getByRole("heading", { level: 1 })).toContainText("WebDAV");
      await expect(page.locator("input[maxlength='128']")).toHaveValue("fixture");
      assert.deepEqual(pageErrors, []);
    }

    if (phase === "after") {
      assert.ok(active.height >= 40 && active.height <= 44, JSON.stringify(active));
      assert.equal(active.x, 24);
      assert.ok(radius >= active.height / 2, String(radius));
      assert.equal(title.x, mobile ? 16 : 272);
      assert.equal(title.y, mobile ? 80 : 88);
      assert.equal(gap, 16);
    }
    return { width, height, sidebar: active, radius, title, gridGap: gap, cardWidth: first.width, skeleton };
  } finally {
    await context.close();
  }
}

(async () => {
  await fs.mkdir(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
  try {
    for (const viewport of [[1280, 900, false], [390, 844, true]]) {
      console.log(JSON.stringify(await check(browser, ...viewport)));
    }
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
