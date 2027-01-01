#!/usr/bin/env node
/**
 * EdgeNux Worker deploy for OnSaas/folder (Nuxt cloudflare_module).
 * Nitro 2.11 emits `_EventEmitter` after `_Readable extends _EventEmitter`.
 * Patch to `node:events` then wrangler --no-bundle from dist/server.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { nextReleaseVersion, tagRelease } from "./release-version.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function run(cmd, args, cwd = root) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", env: process.env });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function bin(name) {
  const local = join(root, "node_modules", ".bin", name);
  return existsSync(local) ? local : name;
}

const preview = process.env.DEPLOY_PREVIEW === "1" || process.argv.includes("--preview");
const gitOptions = { cwd: root, encoding: "utf8" };
if (!preview && execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], gitOptions).trim()) {
  console.error("Production deployment requires a clean tracked working tree.");
  process.exit(1);
}

const now = new Date();
const version = preview ? "dev-preview" : nextReleaseVersion(now);
const commit = execFileSync("git", ["rev-parse", "HEAD"], gitOptions).trim();
const releaseVars = {
  NUXT_PUBLIC_APP_VERSION: version,
  NUXT_PUBLIC_APP_COMMIT: commit,
  NUXT_PUBLIC_APP_DEPLOYED_AT: now.toISOString(),
};
Object.assign(process.env, releaseVars);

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

out.vars = { ...src.vars, SYNC_QUEUE_DLQ_NAME: SYNC_QUEUE_DLQ, ...releaseVars };
out.queues = {
  producers: [{ binding: "SYNC_QUEUE", queue: SYNC_QUEUE }],
  consumers: [
    {
      queue: SYNC_QUEUE,
      max_batch_size: 1,
      max_batch_timeout: 30,
      max_retries: 5,
      dead_letter_queue: SYNC_QUEUE_DLQ,
    },
    { queue: SYNC_QUEUE_DLQ, max_batch_size: 10, max_retries: 5 },
  ],
};
// Cron triggers are opt-in: the Workers Free plan caps an account at 5 cron
// triggers and rejects the deploy when any extra schedule is declared.
if (src.triggers) out.triggers = src.triggers;
writeFileSync(wranglerDst, JSON.stringify(out, null, 2) + "\n");

if (src.account_id) process.env.CLOUDFLARE_ACCOUNT_ID = src.account_id;
const deployArgs = ["deploy", "--keep-vars"];
if (!preview) deployArgs.push("--tag", `v${version}`);
run(bin("wrangler"), deployArgs, join(root, "dist/server"));

if (!preview) {
  try {
    console.log(`Published release tag ${tagRelease(version, commit)}`);
  } catch (error) {
    console.error(`Deployment of ${version} succeeded, but release tag v${version} could not be published. Publish the tag manually for commit ${commit}.\n${error.message}`);
    process.exitCode = 1;
  }
}
