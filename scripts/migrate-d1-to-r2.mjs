#!/usr/bin/env node
/**
 * Copy the folder-sync D1 database into System R2 `.folder/` JSON.
 *
 *   node scripts/migrate-d1-to-r2.mjs --backup ./folder-sync-backup.json
 *   node scripts/migrate-d1-to-r2.mjs --backup ./folder-sync-backup.json --dry-run
 *   node scripts/migrate-d1-to-r2.mjs --backup ./folder-sync-backup.json --force
 *
 * Reads CF_ACCOUNT_ID, CF_API_TOKEN, R2_BUCKET, and optional CF_R2_API_TOKEN
 * from the environment. Does not embed credentials. Importing this module does
 * not read D1 or write R2; the entrypoint runs only when the file is executed.
 */
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SYNC_DATABASE_NAME = "folder-sync";
export const SYNC_TABLES = [
  "sync_jobs",
  "sync_runs",
  "transfer_items",
  "sync_snapshots",
  "file_events",
  "file_event_deliveries",
  "file_event_outbox",
  "system_write_log",
  "sync_dead_letters",
  "autoclean_state",
];
export const PAGE_SIZE = 100;

const API = "https://api.cloudflare.com/client/v4";
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");

export function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
}

export function parseMigrateArgs(argv) {
  const out = { backup: "", dryRun: false, force: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--force") out.force = true;
    else if (arg === "--backup") {
      out.backup = argv[index + 1] || "";
      index += 1;
    } else if (arg.startsWith("--backup=")) out.backup = arg.slice("--backup=".length);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!out.backup) throw new Error("--backup <path> is required");
  return out;
}

export function tally(objects) {
  const counts = {};
  for (const object of objects) counts[object.kind] = (counts[object.kind] || 0) + 1;
  return counts;
}

/** A database that has not applied 0005/0006 is still copyable. */
export function isMissingRelationError(error) {
  const message = String(error && error.message ? error.message : error);
  return /no such (table|column)/i.test(message);
}

export function tablePageSql(table, limit, offset) {
  if (!SYNC_TABLES.includes(table)) throw new Error(`Unknown table ${table}`);
  if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(offset) || offset < 0) {
    throw new Error("Invalid page");
  }
  return { sql: `SELECT * FROM ${table} LIMIT ? OFFSET ?`, params: [limit, offset] };
}

/** D1 /query returns either result[0].results or a single result object. */
export function d1Rows(payload) {
  const result = payload?.result;
  const first = Array.isArray(result) ? result[0] : result;
  const rows = first?.results;
  if (!Array.isArray(rows)) throw new Error("D1 query returned no results array");
  return rows;
}

/** R2 list returns either a result array or result.objects. */
export function r2ListPage(payload) {
  const result = payload?.result;
  const info = payload?.result_info ?? {};
  if (Array.isArray(result)) {
    return {
      objects: result,
      cursor: info.cursor || "",
      truncated: Boolean(info.is_truncated ?? info.truncated),
    };
  }
  if (result && Array.isArray(result.objects)) {
    return {
      objects: result.objects,
      cursor: result.cursor || info.cursor || "",
      truncated: Boolean(result.truncated ?? result.is_truncated ?? info.is_truncated),
    };
  }
  return { objects: [], cursor: "", truncated: false };
}

export function r2ObjectUrl(accountId, bucket, key) {
  return `${API}/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucket)}/objects/${encodeURIComponent(key)}`;
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

async function cf(url, token, init = {}) {
  const headers = { Authorization: `Bearer ${token}`, ...init.headers };
  if (init.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const response = await fetch(url, { ...init, headers });
  const text = await response.text();
  let payload = {};
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = {};
    }
  }
  if (!response.ok || payload.success === false) {
    const detail = Array.isArray(payload.errors) && payload.errors.length
      ? payload.errors.map(error => error.message || error.code).join("; ")
      : `HTTP ${response.status}`;
    throw new Error(`Cloudflare API ${response.status} ${new URL(url).pathname}: ${detail}`);
  }
  return payload;
}

async function findDatabase(accountId, token) {
  for (let page = 1; page <= 20; page += 1) {
    const url = new URL(`${API}/accounts/${encodeURIComponent(accountId)}/d1/database`);
    url.searchParams.set("name", SYNC_DATABASE_NAME);
    url.searchParams.set("per_page", "100");
    url.searchParams.set("page", String(page));
    const payload = await cf(url, token);
    const rows = Array.isArray(payload.result) ? payload.result : [];
    const found = rows.find(row => row?.name === SYNC_DATABASE_NAME);
    const id = found?.uuid || found?.id;
    if (id) return id;
    if (rows.length < 100) break;
  }
  throw new Error(`D1 database ${SYNC_DATABASE_NAME} was not found`);
}

async function readTable(accountId, databaseId, token, table) {
  const rows = [];
  try {
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const query = tablePageSql(table, PAGE_SIZE, offset);
      const payload = await cf(
        `${API}/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}/query`,
        token,
        { method: "POST", body: JSON.stringify(query) },
      );
      const page = d1Rows(payload);
      rows.push(...page);
      if (page.length < PAGE_SIZE) break;
    }
  } catch (error) {
    if (isMissingRelationError(error)) {
      console.log(`source ${table} 0 (table or column missing)`);
      return [];
    }
    throw error;
  }
  return rows;
}

async function objectExists(accountId, bucket, token, key) {
  const url = r2ObjectUrl(accountId, bucket, key);
  let response = await fetch(url, { method: "HEAD", headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 405 || response.status === 501) {
    response = await fetch(url, { method: "GET", headers: { Authorization: `Bearer ${token}` } });
  }
  if (response.status === 404) return false;
  if (response.ok) return true;
  const detail = await response.text();
  throw new Error(`R2 lookup ${response.status} for ${key}: ${detail.slice(0, 200)}`);
}

async function putObject(accountId, bucket, token, key, body) {
  const response = await fetch(r2ObjectUrl(accountId, bucket, key), {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`R2 put ${response.status} for ${key}: ${detail.slice(0, 200)}`);
  }
}

async function listFolder(accountId, bucket, token) {
  const keys = [];
  let cursor = "";
  for (let page = 0; page < 1000; page += 1) {
    const url = new URL(`${API}/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucket)}/objects`);
    url.searchParams.set("prefix", ".folder/");
    url.searchParams.set("per_page", "1000");
    if (cursor) url.searchParams.set("cursor", cursor);
    const listed = r2ListPage(await cf(url, token));
    for (const object of listed.objects) if (object?.key) keys.push(object.key);
    if (!listed.truncated || !listed.cursor || listed.cursor === cursor) break;
    cursor = listed.cursor;
  }
  return keys;
}

async function runMigration(documentsFromD1) {
  const args = parseMigrateArgs(process.argv.slice(2));
  const accountId = requiredEnv("CF_ACCOUNT_ID");
  const d1Token = requiredEnv("CF_API_TOKEN");
  const bucket = requiredEnv("R2_BUCKET");
  const r2Token = process.env.CF_R2_API_TOKEN || d1Token;
  const databaseId = await findDatabase(accountId, d1Token);
  const tables = {};
  for (const table of SYNC_TABLES) {
    tables[table] = await readTable(accountId, databaseId, d1Token, table);
    console.log(`source ${table} ${tables[table].length}`);
  }
  await mkdir(path.dirname(path.resolve(args.backup)), { recursive: true });
  await writeFile(args.backup, `${JSON.stringify({
    exportedAt: new Date().toISOString(),
    database: SYNC_DATABASE_NAME,
    databaseId,
    tables,
  }, null, 2)}\n`);
  console.log(`backup ${args.backup}`);

  const objects = documentsFromD1(tables, Date.now());
  const totals = tally(objects);
  const written = {};
  const skipped = {};
  for (const object of objects) {
    const present = args.force ? false : await objectExists(accountId, bucket, r2Token, object.key);
    if (present) {
      skipped[object.kind] = (skipped[object.kind] || 0) + 1;
      continue;
    }
    written[object.kind] = (written[object.kind] || 0) + 1;
    if (!args.dryRun) await putObject(accountId, bucket, r2Token, object.key, object.body);
  }
  const kinds = [...new Set([...Object.keys(totals), ...Object.keys(written), ...Object.keys(skipped)])].sort();
  const mode = args.dryRun ? "dry-run" : "write";
  for (const kind of kinds) {
    console.log(`${mode} ${kind} source=${totals[kind] || 0} written=${written[kind] || 0} skipped=${skipped[kind] || 0}`);
  }
  const listed = await listFolder(accountId, bucket, r2Token);
  console.log(`.folder/ objects ${listed.length}`);
  for (const key of listed) console.log(`  ${key}`);
}

if (invokedDirectly() && !process.env.FOLDER_MIGRATE_TSX) {
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", fileURLToPath(import.meta.url), ...process.argv.slice(2)],
    { stdio: "inherit", env: { ...process.env, FOLDER_MIGRATE_TSX: "1" }, cwd: repoRoot },
  );
  process.exit(result.status ?? 1);
}

if (invokedDirectly()) {
  const { documentsFromD1 } = await import("../server/sync/r2-layout.ts");
  await runMigration(documentsFromD1);
}
