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
  const precomputed = fs.readFileSync(path.resolve("dist/server/chunks/_/client.precomputed.mjs"), "utf8");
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

async function setupContext(browser, origin, { width, height, mobile, locale, scheme }) {
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: mobile,
    isMobile: mobile,
    locale,
    colorScheme: scheme,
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
  for (let a=0;;a++) { try { await page.goto(new URL(routePath, origin).href, { waitUntil: "domcontentloaded" }); break; } catch(e) { if (a>=2) throw e; await page.waitForTimeout(1000); } }
  page.on("console",m=>console.log("CONSOLE",m.type(),m.text().slice(0,300))); page.on("pageerror",e=>console.log("PAGEERROR",String(e).slice(0,300))); try{ await page.locator("[data-files-toolbar]").waitFor({ timeout: 20000 }); }catch(e){ console.log("BODY", (await page.evaluate(()=>document.body.innerText.slice(0,500)))); await page.screenshot({path:"/tmp/debug-page.png"}); throw e; }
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

async function measureSort(page) {
  return page.evaluate(() => {
    const r = (n) => Math.round(n * 100) / 100;
    const q = (s) => document.querySelector(s);
    const sort = q("[data-toolbar-control=sort]");
    if (!sort) return null;
    const dir = sort.querySelector("button");
    const sel = sort.querySelector("[role=combobox]");
    const text = sel.querySelector("span.truncate") || sel.querySelector("span");
    const icon = sel.querySelector("svg:last-of-type");
    const range = document.createRange(); range.selectNodeContents(text);
    const tr = range.getBoundingClientRect();
    const ir = icon.getBoundingClientRect();
    const w = (e) => r(e.getBoundingClientRect().width);
    return { sortW: w(sort), dirW: w(dir), selW: w(sel), textW: r(tr.width), textRight: r(tr.right), iconLeft: r(ir.left), gap: r(ir.left - tr.right), scrollW: text.scrollWidth, clientW: text.clientWidth, truncated: text.scrollWidth > text.clientWidth, text: text.textContent.trim(), sortH: r(sort.getBoundingClientRect().height) };
  });
}
(async () => {
  const [, , phase, outRoot = "shots-sort-tight"] = process.argv;
  const started = await startDistServer();
  let browser = null;
  const launch = () => chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", args: ["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"] });
  const result = {};
  try {
    const dir = path.resolve(outRoot, phase);
    await fsp.mkdir(dir, { recursive: true });
    const jobs = [];
    for (const [w, h, mobile] of [[390, 844, true], [360, 800, true], [1280, 900, false]])
      for (const scheme of ["light", "dark"]) jobs.push({ w, h, mobile, scheme, route: "/", shot: `home-${w}-${scheme}`, locale: "zh-CN" });
    jobs.push({ w: 390, h: 844, mobile: true, scheme: "dark", route: "/mount/archive", shot: "mount-390-dark", locale: "zh-CN" });
    jobs.push({ w: 390, h: 844, mobile: true, scheme: "dark", route: "/trash", shot: "trash-390-dark", locale: "zh-CN" });
    jobs.push({ w: 390, h: 844, mobile: true, scheme: "dark", route: "/", shot: "home-390-en-dark", locale: "en" });
    jobs.push({ w: 360, h: 800, mobile: true, scheme: "dark", route: "/", shot: "home-360-en-dark", locale: "en" });
    browser = await launch();
    const only = process.env.ONLY ? process.env.ONLY.split(",") : null;
    for (const j of jobs.filter(j=>!only||only.includes(j.shot))) {
      const ctx = await setupContext(browser, started.origin, { width: j.w, height: j.h, mobile: j.mobile, locale: j.locale, scheme: j.scheme });
      const page = await ctx.newPage();
      await openRoute(page, started.origin, j.route);
      await page.evaluate((s) => { document.documentElement.classList.toggle("dark", s === "dark"); document.documentElement.classList.toggle("light", s !== "dark"); }, j.scheme);
      await page.waitForTimeout(200);
      const m = await measureToolbar(page);
      const s = await measureSort(page);
      result[j.shot] = { ...m, sort: s };
      await page.screenshot({ path: path.join(dir, j.shot + ".png"), animations: "disabled" });
      if (j.route === "/" && j.mobile && j.scheme === "dark" && j.locale === "zh-CN" && j.w === 390) {
        const sc = await page.locator("[data-toolbar-control=sort]").boundingBox();
        await page.screenshot({ path: path.join(dir, `sort-crop-390-${phase}.png`), animations: "disabled", clip: { x: 0, y: Math.max(0, sc.y - 16), width: 390, height: sc.height + 120 }, scale: "device" });
      }
      await ctx.close();
    }
    const mf=path.join(dir,"metrics.json"); const prev=fs.existsSync(mf)?JSON.parse(fs.readFileSync(mf,"utf8")):{}; fs.writeFileSync(mf, JSON.stringify({...prev,...result}, null, 1));
    console.log("ok", Object.keys(result).length);
  } finally { if (browser) await browser.close().catch(()=>{}); started.server.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
