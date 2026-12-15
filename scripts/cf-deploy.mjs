#!/usr/bin/env node
/**
 * EdgeNux Worker deploy for OnSaas/folder (Nuxt cloudflare_module).
 * Nitro 2.11 emits `_EventEmitter` after `_Readable extends _EventEmitter`.
 * Patch to `node:events` then wrangler --no-bundle from dist/server.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function run(cmd, args, cwd = root) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", env: process.env });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function bin(name) {
  const local = join(root, "node_modules", ".bin", name);
  return existsSync(local) ? local : name;
}

run(bin("nuxt"), ["build"]);

const nitroPath = join(root, "dist/server/chunks/nitro/nitro.mjs");
let nitro = readFileSync(nitroPath, "utf8");
if (!nitro.includes('from "node:events"')) {
  nitro = 'import { EventEmitter as _EventEmitter } from "node:events";' + nitro;
}
nitro = nitro.replace("class _EventEmitter{", "class _UnusedEventEmitter{");
writeFileSync(nitroPath, nitro);

const wranglerSrc = join(root, "wrangler.jsonc");
const wranglerDst = join(root, "dist/server/wrangler.jsonc");
if (!existsSync(wranglerSrc)) {
  console.error(
    "请先复制 wrangler.example.jsonc 为 wrangler.jsonc 并填写配置"
  );
  process.exit(1);
}
const src = JSON.parse(
  readFileSync(wranglerSrc, "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1")
);
const out = {
  name: src.name,
  account_id: src.account_id,
  main: "index.mjs",
  compatibility_date: src.compatibility_date,
  compatibility_flags: src.compatibility_flags || ["nodejs_compat"],
  no_bundle: true,
  find_additional_modules: true,
  base_dir: ".",
  rules: [{ type: "ESModule", globs: ["**/*.mjs"], fallthrough: true }],
  observability: src.observability || { enabled: true },
  kv_namespaces: src.kv_namespaces,
  r2_buckets: src.r2_buckets,
  routes: src.routes,
  assets: { binding: "ASSETS", directory: "../public" },
};

const SYNC_QUEUE = "folder-sync";
const SYNC_QUEUE_DLQ = "folder-sync-dlq";

async function lookupD1Id(accountId) {
  if (process.env.CLOUDFLARE_D1_SYNC_ID) return process.env.CLOUDFLARE_D1_SYNC_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) return "";
  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) return "";
    const body = await res.json();
    const found = (body.result || []).find((db) => db.name === "folder-sync");
    return found?.uuid || "";
  } catch {
    return "";
  }
}

const d1Id = await lookupD1Id(process.env.CLOUDFLARE_ACCOUNT_ID || src.account_id);
if (d1Id) {
  out.d1_databases = [
    { binding: "SYNC_DB", database_name: "folder-sync", database_id: d1Id },
  ];
} else if (process.env.CLOUDFLARE_ALLOW_LEGACY_SYNC === "1") {
  console.warn(
    "[deploy] folder-sync D1 not found; deploying without SYNC_DB (legacy KV sync fallback)"
  );
} else {
  console.error(
    "[deploy] folder-sync D1 not found. Create the database and " +
      "wrangler d1 migrations apply folder-sync --remote, or set " +
      "CLOUDFLARE_ALLOW_LEGACY_SYNC=1 to deploy without the P3 engine."
  );
  process.exit(1);
}

out.vars = { ...out.vars, SYNC_QUEUE_DLQ_NAME: SYNC_QUEUE_DLQ };
out.queues = {
  producers: [{ binding: "SYNC_QUEUE", queue: SYNC_QUEUE }],
  consumers: [
    {
      queue: SYNC_QUEUE,
      max_batch_size: 10,
      max_batch_timeout: 30,
      max_retries: 5,
      dead_letter_queue: SYNC_QUEUE_DLQ,
    },
    ...(d1Id ? [{ queue: SYNC_QUEUE_DLQ, max_batch_size: 10, max_retries: 5 }] : []),
  ],
};
// Cron triggers are opt-in: the Workers Free plan caps an account at 5 cron
// triggers and rejects the deploy when any extra schedule is declared.
if (src.triggers) out.triggers = src.triggers;
writeFileSync(wranglerDst, JSON.stringify(out, null, 2) + "\n");

if (src.account_id) process.env.CLOUDFLARE_ACCOUNT_ID = src.account_id;
run(bin("wrangler"), ["deploy", "--keep-vars"], join(root, "dist/server"));
