#!/usr/bin/env node
/**
 * Copy the legacy KV file index into System R2 `.folder/index.json`.
 *
 *   node scripts/migrate-kv-index-to-r2.mjs --backup <new-file> [--dry-run | --force]
 *
 * Read-only on KV. Writes one R2 object, or nothing with --dry-run.
 * Does not embed credentials.
 *
 *   CLOUDFLARE_ACCOUNT_ID or CF_ACCOUNT_ID
 *   CLOUDFLARE_API_TOKEN or CF_API_TOKEN
 *   CLOUDFLARE_KV_NAMESPACE_ID, otherwise title lookup
 *     (CLOUDFLARE_KV_NAMESPACE_TITLE, default folder-kv)
 *   CLOUDFLARE_R2_BUCKET_NAME or R2_BUCKET_NAME or R2_BUCKET
 *     (default folder). The Worker binding name is BLOB.
 *   Optional R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY select the S3
 *     conditional-write path. Otherwise the Cloudflare API token is used.
 */
import { isDeepStrictEqual } from "node:util";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { AwsClient } from "aws4fetch";

const objectKey = ".folder/index.json";
const API = "https://api.cloudflare.com/client/v4";
export const DEFAULT_KV_TITLE = "folder-kv";
export const DEFAULT_R2_BUCKET = "folder";

export function isLegacyIndexKey(key) {
  return /^(file:|idx:(?:path:|children:|trash:|favorites:)|idx:user:.+:(?:files|root)$)/.test(key);
}

export function mapLegacyIndex(entries, updatedAt) {
  const values = new Map(entries);
  const owners = new Map();
  const parents = new Map();
  const paths = new Map();
  for (const [key, value] of values) {
    const owner = /^idx:user:(.+):(?:files|root)$|^idx:trash:(.+)$/.exec(key);
    const parent = /^idx:children:([^:]+):(.+)$/.exec(key);
    const path = /^idx:path:([^:]+):(.+)$/.exec(key);
    if (owner && Array.isArray(value)) {
      for (const id of value) owners.set(id, owner[1] ?? owner[2]);
    }
    if (parent && Array.isArray(value)) {
      for (const id of value) parents.set(id, { bucketName: parent[1], parentId: parent[2] });
    }
    if (path && typeof value === "string") paths.set(value, { bucketName: path[1], path: path[2] });
  }
  const records = [];
  const favorites = {};
  const skipped = [];
  for (const [key, value] of values) {
    if (key.startsWith("idx:favorites:")) {
      if (!Array.isArray(value) || value.some(id => typeof id !== "string")) {
        throw new Error(`Invalid KV favorites record ${key}`);
      }
      Object.defineProperty(favorites, key.slice("idx:favorites:".length), {
        value: [...new Set(value)], enumerable: true,
      });
    }
    if (!key.startsWith("file:")) continue;
    if (!value || typeof value !== "object" || Array.isArray(value) || value.id !== key.slice(5)) {
      throw new Error(`Invalid KV file record ${key}`);
    }
    const { visibility, sharedCount, ...file } = value;
    const listedParent = parents.get(file.id);
    const listedPath = paths.get(file.id);
    file.userId ||= owners.get(file.id);
    file.bucketName ||= listedPath?.bucketName || listedParent?.bucketName;
    file.parentId ||= listedParent?.parentId;
    file.path ||= listedPath?.path;
    if (file.type === undefined && file.contentType === "folder") file.type = "folder";
    if ([file.userId, file.bucketName, file.parentId, file.path, file.type, file.name]
      .some(field => typeof field !== "string" || field.length === 0)) {
      throw new Error(`Could not resolve required metadata for ${key}`);
    }
    const relative = file.path.replace(/^\/+/, "").split("/");
    if (relative[0] === ".folder" || (relative[0] === file.bucketName && relative[1] === ".folder")) {
      skipped.push(key);
      continue;
    }
    records.push(file);
  }
  // Existing path owners win lookups if the old index contains duplicate live rows.
  const pathPriority = file => values.get(`idx:path:${file.bucketName}:${file.path}`) === file.id ? 1 : 0;
  records.sort((a, b) => pathPriority(a) - pathPriority(b) || a.id.localeCompare(b.id));
  return { index: { version: 1, updatedAt, records, favorites }, skipped };
}

export function verifyIndex(expected, actual) {
  if (actual?.version !== expected.version || actual.records?.length !== expected.records.length ||
      !isDeepStrictEqual(actual.favorites, expected.favorites)) {
    throw new Error("R2 index record or favorites count/content does not match");
  }
  const rows = new Map(actual.records.map(file => [file.id, file]));
  if (rows.size !== expected.records.length) throw new Error("R2 index contains duplicate IDs");
  for (const record of expected.records) {
    if (!isDeepStrictEqual(rows.get(record.id), record)) throw new Error(`R2 record mismatch for ${record.id}`);
  }
  const sample = [...new Set([0, Math.floor(expected.records.length / 2), expected.records.length - 1])]
    .map(position => expected.records[position]?.id).filter(Boolean);
  return { verifiedRecords: rows.size, verifiedSampleIds: sample };
}

export function migrationConfig(env = process.env) {
  const bucketFrom = env.CLOUDFLARE_R2_BUCKET_NAME ? "CLOUDFLARE_R2_BUCKET_NAME"
    : env.R2_BUCKET_NAME ? "R2_BUCKET_NAME"
    : env.R2_BUCKET ? "R2_BUCKET"
    : "default";
  return {
    accountId: env.CLOUDFLARE_ACCOUNT_ID || env.CF_ACCOUNT_ID || "",
    token: env.CLOUDFLARE_API_TOKEN || env.CF_API_TOKEN || "",
    namespaceId: env.CLOUDFLARE_KV_NAMESPACE_ID || "",
    namespaceTitle: env.CLOUDFLARE_KV_NAMESPACE_TITLE || DEFAULT_KV_TITLE,
    bucket: env.CLOUDFLARE_R2_BUCKET_NAME || env.R2_BUCKET_NAME || env.R2_BUCKET || DEFAULT_R2_BUCKET,
    bucketFrom,
    accessKeyId: env.R2_ACCESS_KEY_ID || "",
    secretAccessKey: env.R2_SECRET_ACCESS_KEY || "",
  };
}

/** Use an explicit namespace id, or the single namespace with the given title. */
export function selectNamespace(namespaces, { id, title }) {
  if (id) return { id, title, source: "id" };
  const matches = (namespaces || []).filter(ns => ns && ns.title === title && ns.id);
  if (matches.length === 1) return { id: matches[0].id, title, source: "title" };
  if (matches.length === 0) {
    throw new Error(`No KV namespace titled ${JSON.stringify(title)}. Set CLOUDFLARE_KV_NAMESPACE_ID.`);
  }
  throw new Error(`Multiple KV namespaces titled ${JSON.stringify(title)}. Set CLOUDFLARE_KV_NAMESPACE_ID.`);
}

function requireAccount(config) {
  if (!config.accountId) throw new Error("Set CLOUDFLARE_ACCOUNT_ID (or CF_ACCOUNT_ID)");
  if (!config.token) throw new Error("Set CLOUDFLARE_API_TOKEN (or CF_API_TOKEN)");
  return config;
}

async function cfJson(url, token) {
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`Cloudflare request failed (HTTP ${response.status})`);
  const payload = await response.json();
  if (!payload?.success) throw new Error("Cloudflare request failed");
  return payload;
}

async function listNamespaces(config) {
  const namespaces = [];
  for (let page = 1; page <= 20; page += 1) {
    const url = new URL(`${API}/accounts/${encodeURIComponent(config.accountId)}/storage/kv/namespaces`);
    url.searchParams.set("per_page", "100");
    url.searchParams.set("page", String(page));
    const payload = await cfJson(url, config.token);
    const batch = Array.isArray(payload.result) ? payload.result : [];
    namespaces.push(...batch);
    const total = payload.result_info?.total_count;
    if (!batch.length || (typeof total === "number" && namespaces.length >= total)) break;
  }
  return namespaces;
}

async function resolveNamespace(config) {
  const choice = { id: config.namespaceId, title: config.namespaceTitle };
  if (choice.id) return selectNamespace([], choice);
  return selectNamespace(await listNamespaces(config), choice);
}

async function readKvIndex(config, namespaceId) {
  const base = `${API}/accounts/${encodeURIComponent(config.accountId)}/storage/kv/namespaces/${encodeURIComponent(namespaceId)}`;
  const listed = new Set();
  const cursors = new Set();
  const get = async (target) => {
    const response = await fetch(target, { method: "GET", headers: { authorization: `Bearer ${config.token}` } });
    if (!response.ok) throw new Error(`Cloudflare KV request failed (HTTP ${response.status})`);
    return response.json();
  };
  let cursor;
  do {
    const query = new URLSearchParams({ limit: "1000" });
    if (cursor) query.set("cursor", cursor);
    const page = await get(`${base}/keys?${query}`);
    if (!page.success || !Array.isArray(page.result)) throw new Error("Cloudflare KV list failed");
    for (const { name } of page.result) if (isLegacyIndexKey(name)) listed.add(name);
    cursor = page.result_info?.cursor;
    if (cursor && cursors.has(cursor)) throw new Error("Cloudflare KV cursor repeated");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  const names = [...listed].sort();
  const entries = [];
  for (let offset = 0; offset < names.length; offset += 16) {
    const batch = await Promise.all(names.slice(offset, offset + 16).map(async key =>
      [key, await get(`${base}/values/${encodeURIComponent(key)}`)]));
    entries.push(...batch);
  }
  return entries;
}

function r2ApiUrl(accountId, bucket) {
  return `${API}/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucket)}/objects/${encodeURIComponent(objectKey)}`;
}

async function readBack(actual, index) {
  if (actual?.updatedAt !== index.updatedAt || !isDeepStrictEqual(actual?.records, index.records)) {
    throw new Error("R2 verification did not read back the written snapshot");
  }
  return verifyIndex(index, actual);
}

async function writeAndVerifyApi(index, force, config) {
  const url = r2ApiUrl(config.accountId, config.bucket);
  const headers = { authorization: `Bearer ${config.token}` };
  const existing = await fetch(url, { method: "GET", headers });
  if (existing.ok && !force) {
    const verified = verifyIndex(index, await existing.json());
    console.log(JSON.stringify({ operation: "already migrated", transport: "cloudflare-api", bucket: config.bucket, ...verified }));
    return;
  }
  if (!existing.ok && existing.status !== 404) throw new Error(`R2 GET failed (HTTP ${existing.status})`);
  await existing.body?.cancel();
  const response = await fetch(url, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(index),
  });
  if (!response.ok) throw new Error(`R2 PUT failed (HTTP ${response.status})`);
  await response.body?.cancel();
  const saved = await fetch(url, { method: "GET", headers });
  if (!saved.ok) throw new Error(`R2 verification GET failed (HTTP ${saved.status})`);
  const verified = await readBack(await saved.json(), index);
  console.log(JSON.stringify({ operation: "written", transport: "cloudflare-api", bucket: config.bucket, ...verified }));
}

async function writeAndVerifyS3(index, force, config) {
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: "s3", region: "auto",
  });
  const url = `https://${encodeURIComponent(config.accountId)}.r2.cloudflarestorage.com/${encodeURIComponent(config.bucket)}/${objectKey}`;
  const existing = await client.fetch(url);
  if (existing.ok && !force) {
    const verified = verifyIndex(index, await existing.json());
    console.log(JSON.stringify({ operation: "already migrated", transport: "s3", bucket: config.bucket, ...verified }));
    return;
  }
  if (!existing.ok && existing.status !== 404) throw new Error(`R2 GET failed (HTTP ${existing.status})`);
  const etag = existing.headers.get("etag");
  if (existing.ok && !etag) throw new Error("Existing R2 index returned no ETag");
  await existing.body?.cancel();
  const response = await client.fetch(url, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      ...(etag ? { "if-match": etag } : { "if-none-match": "*" }),
    },
    body: JSON.stringify(index),
  });
  if (!response.ok) throw new Error(`Conditional R2 PUT failed (HTTP ${response.status})`);
  const saved = await client.fetch(url);
  if (!saved.ok) throw new Error(`R2 verification GET failed (HTTP ${saved.status})`);
  const verified = await readBack(await saved.json(), index);
  console.log(JSON.stringify({ operation: "written", transport: "s3", bucket: config.bucket, ...verified }));
}

async function writeAndVerify(index, force, config) {
  if (config.accessKeyId || config.secretAccessKey) {
    if (!config.accessKeyId || !config.secretAccessKey) {
      throw new Error("Set both R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY, or neither to use CLOUDFLARE_API_TOKEN");
    }
    await writeAndVerifyS3(index, force, config);
    return;
  }
  await writeAndVerifyApi(index, force, config);
}

async function main() {
  const { values } = parseArgs({ options: {
    "dry-run": { type: "boolean" }, backup: { type: "string" }, force: { type: "boolean" }, help: { type: "boolean" },
  } });
  if (values.help) {
    console.log("Usage: node scripts/migrate-kv-index-to-r2.mjs --backup <new-file> [--dry-run | --force]");
    console.log("KV is read-only. R2 object: .folder/index.json on the BLOB bucket (default name folder).");
    console.log("Namespace: CLOUDFLARE_KV_NAMESPACE_ID, or title folder-kv (CLOUDFLARE_KV_NAMESPACE_TITLE).");
    return;
  }
  if (!values.backup || (values["dry-run"] && values.force)) {
    throw new Error("Specify --backup <new-file>. Use at most one of --dry-run or --force.");
  }
  const config = requireAccount(migrationConfig());
  const namespace = await resolveNamespace(config);
  console.log(JSON.stringify({
    accountId: config.accountId,
    namespaceId: namespace.id,
    namespaceTitle: namespace.title,
    namespaceSource: namespace.source,
    bucket: config.bucket,
    bucketFrom: config.bucketFrom,
    binding: "BLOB",
    objectKey,
    transport: config.accessKeyId ? "s3" : "cloudflare-api",
  }));
  const entries = await readKvIndex(config, namespace.id);
  const exportedAt = Date.now();
  await writeFile(values.backup, JSON.stringify({ version: 1, exportedAt, entries }, null, 2) + "\n",
    { flag: "wx", mode: 0o600 });
  const { index, skipped } = mapLegacyIndex(entries, exportedAt);
  console.log(JSON.stringify({
    kvIndexKeys: entries.length, records: index.records.length,
    folders: index.records.filter(file => file.type === "folder").length,
    trashed: index.records.filter(file => file.deletedAt).length,
    favorites: Object.values(index.favorites).flat().length,
    hiddenRecordsExcluded: skipped.length, bytes: Buffer.byteLength(JSON.stringify(index)),
    dryRun: Boolean(values["dry-run"]),
  }));
  if (!values["dry-run"]) await writeAndVerify(index, values.force, config);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
