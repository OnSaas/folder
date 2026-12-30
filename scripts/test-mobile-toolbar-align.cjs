/*
 * Verifies unified mobile & desktop toolbar geometry across Home, Recent, Favorites, Trash, and Mount.
 * Run with Playwright on NODE_PATH. Uses TOOLBAR_ORIGIN if set, otherwise serves dist/public directly.
 * Optional: TOOLBAR_SHOTS=<dir> writes verification screenshots, CHROMIUM_PATH selects a browser binary.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");
const lucide = require("@iconify-json/lucide/icons.json");

const shotsDir = process.env.TOOLBAR_SHOTS ? path.resolve(process.env.TOOLBAR_SHOTS) : "";
const date = "2026-12-30T12:00:00Z";
const files = [
  { name: "Projects", type: "folder", count: 3 },
  { name: "Notes.txt", type: "text/plain", size: 2048 },
].map((file, index) => ({
  ...file,
  id: String(index + 1),
  path: file.name,
  contentType: file.type === "folder" ? "" : file.type,
  bucketName: "fixture",
  updatedAt: date,
  createdAt: date,
}));
const trashFiles = [
  {
    id: "t1",
    name: "Old.txt",
    type: "text/plain",
    path: "Old.txt",
    contentType: "text/plain",
    size: 1024,
    bucketName: "fixture",
    updatedAt: date,
    createdAt: date,
    deletedAt: date,
  },
];
const fixtures = {
  "/api/_auth/session": { user: { name: "Local fixture" } },
  "/api/retention": [],
  "/api/bucket": { name: "Fixture", size: 5400000000 },
  "/api/sync/jobs": [],
  "/api/transfers": [],
  "/api/transfers/activity": [],
  "/api/mounts/archive/list": {
    items: [{ id: "m1", name: "Backups", type: "folder", path: "Backups", storageId: "archive" }],
  },
  "/api/storages": [
    { id: "archive", name: "Archive", mountPath: "archive", type: "s3", enabled: true, status: "ok" },
  ],
  "/api/files/list/root": { data: files },
  "/api/files/recent": { data: files },
  "/api/files/favorites": { data: files },
  "/api/files/trash": { data: trashFiles },
};

const mimeTypes = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

function startDistServer() {
  const distPublic = path.resolve("dist/public");
  const precomputed = fs.readFileSync(path.resolve("dist/server/chunks/build/client.precomputed.mjs"), "utf8");
  const entryJsMatch = precomputed.match(/file:"([^"]+\.js)",name:"entry",src:/);
  const entryCssMatch = fs.readdirSync(path.join(distPublic, "_nuxt")).find((f) => /^entry\..+\.css$/.test(f));
  assert.ok(entryJsMatch && entryCssMatch, "Run `pnpm build` first or provide TOOLBAR_ORIGIN");
  const latestBuild = JSON.parse(fs.readFileSync(path.join(distPublic, "_nuxt/builds/latest.json"), "utf8"));
  const nitroSrc = fs.readFileSync(path.resolve("dist/server/chunks/nitro/nitro.mjs"), "utf8");
  const pubAnchor = nitroSrc.indexOf("public:{storageLimitGb:");
  assert.ok(pubAnchor >= 0, "Could not locate public runtimeConfig in dist/server/chunks/nitro/nitro.mjs");
  let depth = 0;
  const pubStart = nitroSrc.indexOf("{", pubAnchor);
  let pubEnd = pubStart;
  for (let i = pubStart; i < nitroSrc.length; i++) {
    if (nitroSrc[i] === "{") depth++;
    else if (nitroSrc[i] === "}") {
      depth--;
      if (depth === 0) {
        pubEnd = i + 1;
        break;
      }
    }
  }
  const publicConfigJs = nitroSrc.slice(pubStart, pubEnd);
  const html = `<!DOCTYPE html>
<html class="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="/_nuxt/${entryCssMatch}" crossorigin>
  <script type="module" src="/_nuxt/${entryJsMatch[1]}" crossorigin></script>
</head>
<body>
  <div id="__nuxt"></div>
  <script type="application/json" data-nuxt-data="nuxt-app" data-ssr="false" id="__NUXT_DATA__">[{"prerenderedAt":1,"serverRendered":2},1798661155458,false]</script>
  <script>window.__NUXT__={};window.__NUXT__.config={public:${publicConfigJs},app:{baseURL:"/",buildId:"${latestBuild.id}",buildAssetsDir:"/_nuxt/",cdnURL:""}}</script>
</body>
</html>`;

  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      const filePath = path.join(distPublic, decodeURIComponent(u.pathname));
      if (u.pathname !== "/" && filePath.startsWith(distPublic) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        res.writeHead(200, { "content-type": mimeTypes[path.extname(filePath)] || "application/octet-stream" });
        fs.createReadStream(filePath).pipe(res);
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function near(actual, expected, tol = 0.5, label = "") {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} (+/-${tol}), got ${actual}`
  );
}

async function setupContext(browser, origin, { width, height, mobile, locale }) {
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: mobile,
    isMobile: mobile,
    locale,
    colorScheme: "dark",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  await context.addCookies([
    { name: "folder_locale", value: locale, url: origin },
    { name: "folder_view", value: "grid", url: origin },
  ]);
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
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
    return route.fulfill({ json: fixtures[url.pathname] ?? {} });
  });
  return context;
}

async function measureToolbar(page) {
  return page.evaluate(() => {
    const toolbar = document.querySelector("[data-files-toolbar]");
    if (!toolbar) return null;
    const round = (n) => Math.round(n * 100) / 100;
    const controls = {};
    for (const el of toolbar.querySelectorAll("[data-toolbar-control]")) {
      const name = el.getAttribute("data-toolbar-control");
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const radii = [
        parseFloat(style.borderTopLeftRadius),
        parseFloat(style.borderTopRightRadius),
        parseFloat(style.borderBottomRightRadius),
        parseFloat(style.borderBottomLeftRadius),
      ];
      controls[name] = {
        x: round(rect.x),
        y: round(rect.y),
        w: round(rect.width),
        h: round(rect.height),
        right: round(rect.right),
        bottom: round(rect.bottom),
        minRadius: round(Math.min(...radii)),
      };
    }
    const targets = [...toolbar.querySelectorAll("button, [role='combobox']")].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        label: el.getAttribute("aria-label") || (el.innerText || "").trim(),
        w: round(r.width),
        h: round(r.height),
        y: round(r.y),
      };
    });
    const toggleLabelsVisible = [...toolbar.querySelectorAll("[data-toolbar-control='view-toggle'] span")].some((s) => {
      const st = getComputedStyle(s);
      return st.display !== "none" && st.visibility !== "hidden" && s.getBoundingClientRect().width > 0;
    });
    return {
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      toolbar: (() => {
        const r = toolbar.getBoundingClientRect();
        return { x: round(r.x), y: round(r.y), w: round(r.width), h: round(r.height) };
      })(),
      controls,
      targets,
      toggleLabelsVisible,
    };
  });
}

async function openRoute(page, origin, routePath) {
  await page.goto(new URL(routePath, origin).href, { waitUntil: "domcontentloaded" });
  await page.locator("[data-files-toolbar]").waitFor({ timeout: 20000 });
  await page.waitForFunction(
    () => [...document.querySelectorAll("svg.iconify")].every((svg) => svg.childElementCount > 0),
    undefined,
    { timeout: 20000 }
  );
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.waitForTimeout(150);
}

async function maybeShot(page, name) {
  if (!shotsDir) return;
  await fsp.mkdir(shotsDir, { recursive: true });
  await page.screenshot({
    path: path.join(shotsDir, `${name}.png`),
    animations: "disabled",
    style: "nuxt-devtools-frame { display: none !important; }",
  });
}

function assertCapsule(ctrl, name) {
  assert.ok(ctrl, `Missing control ${name}`);
  assert.ok(
    ctrl.minRadius >= ctrl.h / 2 - 0.5,
    `${name} radius (${ctrl.minRadius}) should be capsule (>= ${ctrl.h / 2})`
  );
}

async function runScenario(browser, origin, { label, width, height, mobile, locale, routes }) {
  const context = await setupContext(browser, origin, { width, height, mobile, locale });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e));
    await page.addInitScript(() => localStorage.setItem("nuxt-color-mode", "dark"));

    const results = {};
    for (const route of routes) {
      await openRoute(page, origin, route.path);
      if (route.selectFirst) {
        await page.locator("[data-file-card] [data-file-name]").first().click();
        await page.waitForTimeout(100);
      }
      const m = await measureToolbar(page);
      assert.ok(m, `No toolbar rendered on ${route.path}`);
      assert.equal(m.overflow, false, `${label} ${route.path}: horizontal overflow`);

      const expectedHeight = width < 640 || mobile ? 44 : 32;
      for (const [name, ctrl] of Object.entries(m.controls)) {
        near(ctrl.h, expectedHeight, 0.5, `${label} ${route.path} ${name}.h`);
        assertCapsule(ctrl, `${label} ${route.path} ${name}`);
      }

      if (width < 640 || mobile) {
        for (const t of m.targets) {
          assert.ok(t.w >= 43.5 && t.h >= 43.5, `${label} ${route.path} target "${t.label}" too small: ${t.w}x${t.h}`);
        }
      }

      if (width < 768) {
        assert.equal(m.toggleLabelsVisible, false, `${label} ${route.path}: mobile view toggle must be icon-only`);
      } else {
        assert.equal(m.toggleLabelsVisible, true, `${label} ${route.path}: desktop view toggle should show labels`);
      }

      if (route.path === "/") {
        const { sort, filter, "view-toggle": toggle, new: newBtn, upload } = m.controls;
        assert.ok(sort && filter && toggle && newBtn && upload, `${label}: missing home controls`);
        near(filter.w, expectedHeight, 0.5, `${label} filter circular width`);

        if (width < 640) {
          const expectedGap = width < 360 ? 6 : 8;
          // Row 1: same top edge, consistent gaps, flush with toolbar edges
          near(sort.y, filter.y, 0.5, `${label} row1 sort/filter top`);
          near(filter.y, toggle.y, 0.5, `${label} row1 filter/toggle top`);
          near(filter.x - sort.right, expectedGap, 0.5, `${label} row1 sort-filter gap`);
          near(toggle.x - filter.right, expectedGap, 0.5, `${label} row1 filter-toggle gap`);
          near(sort.x, newBtn.x, 0.5, `${label} left edge align`);
          near(toggle.right, upload.right, 0.5, `${label} right edge align`);
          // Row 2: same top edge, equal widths, 8px gap, same height as Row 1
          near(newBtn.y, upload.y, 0.5, `${label} row2 new/upload top`);
          near(newBtn.w, upload.w, 1, `${label} row2 equal width`);
          near(upload.x - newBtn.right, 8, 0.5, `${label} row2 gap`);
          near(newBtn.y - sort.bottom, 8, 0.5, `${label} row1-row2 gap`);
        } else {
          // Single desktop/tablet row: all five share exact same top edge & height
          for (const [n, c] of Object.entries(m.controls)) {
            near(c.y, sort.y, 0.5, `${label} single-row ${n}.y`);
          }
        }

        if (route.checkInteractions) {
          // Sort dropdown opens downward
          const combobox = page.locator("[data-toolbar-control='sort'] [role='combobox']");
          await combobox.click();
          const listbox = page.getByRole("listbox");
          await listbox.waitFor({ timeout: 5000 });
          const side = await listbox.getAttribute("data-side");
          const listBox = await listbox.boundingBox();
          assert.equal(side, "bottom", `${label}: sort dropdown must open downward`);
          assert.ok(listBox.y >= sort.bottom - 2, `${label}: sort dropdown box should sit below sort capsule`);
          await listbox.getByRole("option").nth(1).click();
          await listbox.waitFor({ state: "hidden", timeout: 5000 });

          // Filter popover opens
          await page.locator("[data-toolbar-control='filter']").click();
          await page.locator("[data-filter-backdrop]").waitFor({ timeout: 5000 });
          await page.locator("[data-filter-backdrop]").click();
          await page.locator("[data-filter-backdrop]").waitFor({ state: "hidden", timeout: 5000 });

          // View toggle switches mode
          const listBtn = page.locator("[data-toolbar-control='view-toggle'] button").first();
          await listBtn.click();
          assert.equal(await listBtn.getAttribute("aria-pressed"), "true");
          const gridBtn = page.locator("[data-toolbar-control='view-toggle'] button").nth(1);
          await gridBtn.click();
          assert.equal(await gridBtn.getAttribute("aria-pressed"), "true");
        }
      }

      if (route.path === "/mount/archive") {
        const { "view-toggle": toggle, new: newBtn, upload } = m.controls;
        assert.ok(toggle && newBtn && upload, `${label}: missing mount controls`);
        if (width < 640) {
          near(newBtn.y, upload.y, 0.5, `${label} mount row2 top`);
          near(newBtn.w, upload.w, 1, `${label} mount row2 equal width`);
          near(upload.x - newBtn.right, 8, 0.5, `${label} mount row2 gap`);
          near(newBtn.y - toggle.bottom, 8, 0.5, `${label} mount row1-row2 gap`);
        } else {
          near(toggle.y, newBtn.y, 0.5, `${label} mount desktop top`);
          near(newBtn.y, upload.y, 0.5, `${label} mount desktop top`);
        }
      }

      if (route.path === "/trash" && route.selectFirst) {
        const { "view-toggle": toggle, "delete-forever": delBtn, "empty-trash": emptyBtn } = m.controls;
        assert.ok(toggle && delBtn && emptyBtn, `${label}: missing trash selected controls`);
        if (width < 640) {
          near(delBtn.y, emptyBtn.y, 0.5, `${label} trash row2 top`);
          near(emptyBtn.x - delBtn.right, 8, 0.5, `${label} trash row2 gap`);
          near(delBtn.y - toggle.bottom, 8, 0.5, `${label} trash row1-row2 gap`);
        }
      }

      if (route.shot) await maybeShot(page, route.shot);
      results[route.shot || route.path] = m.controls;
    }

    assert.deepEqual(errors, [], `${label}: unexpected page errors`);
    console.log(JSON.stringify({ label, width, height, mobile, locale, results }));
  } finally {
    await context.close();
  }
}

(async () => {
  const providedOrigin = process.env.TOOLBAR_ORIGIN;
  const started = providedOrigin ? { server: null, origin: new URL(providedOrigin).origin } : await startDistServer();
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
  });
  try {
    await runScenario(browser, started.origin, {
      label: "mobile-390-zh",
      width: 390,
      height: 844,
      mobile: true,
      locale: "zh-CN",
      routes: [
        { path: "/", shot: "after-390-zh-home", checkInteractions: true },
        { path: "/mount/archive", shot: "after-390-zh-mount" },
        { path: "/trash", selectFirst: true, shot: "after-390-zh-trash" },
        { path: "/recent", shot: "after-390-zh-recent" },
        { path: "/favorites", shot: "after-390-zh-favorites" },
      ],
    });
    await runScenario(browser, started.origin, {
      label: "mobile-390-en",
      width: 390,
      height: 844,
      mobile: true,
      locale: "en",
      routes: [{ path: "/", shot: "after-390-en-home" }],
    });
    await runScenario(browser, started.origin, {
      label: "mobile-360-zh",
      width: 360,
      height: 800,
      mobile: true,
      locale: "zh-CN",
      routes: [{ path: "/" }],
    });
    await runScenario(browser, started.origin, {
      label: "tablet-700-touch",
      width: 700,
      height: 844,
      mobile: true,
      locale: "zh-CN",
      routes: [{ path: "/", shot: "after-700-touch-home" }],
    });
    await runScenario(browser, started.origin, {
      label: "desktop-1280-zh",
      width: 1280,
      height: 900,
      mobile: false,
      locale: "zh-CN",
      routes: [
        { path: "/", shot: "after-1280-zh-home", checkInteractions: true },
        { path: "/mount/archive" },
        { path: "/trash" },
      ],
    });
    console.log("ALL TOOLBAR ALIGNMENT CHECKS PASSED");
  } finally {
    await browser.close();
    started.server?.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
