import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createApp, createError, createRouter, defineEventHandler, getHeader, getMethod, getRequestIP,
  getRequestURL, getRouterParam, readBody, setResponseHeader, setResponseStatus, toWebHandler,
} from "h3";
import { createMcpKey, findMcpKey, reencryptMcpKey } from "../mcp/keys";
import { bucketRepository } from "../repositories/bucket";
import { userRepository } from "../repositories/user";
import { WebDavDriver } from "../storage/drivers/webdav";
import { R2Driver } from "../storage/drivers/r2";
import { keys } from "../storage/keys";
import { setJson, setKvOverride } from "../storage/kv";
import { MemoryKv } from "../storage/memory";
import { assertObjectName, idToPath, pathToId } from "./object-path";
import { safeFetch } from "./ssrf";
import { decryptSecret, encryptSecret, reencryptSecret, storageKeyId } from "./storage-secret";
import { davRelPath, handleDav, hrefFor } from "./webdav";

Object.assign(globalThis, {
  createError, defineEventHandler, getHeader, getMethod, getRequestIP, getRequestURL,
  getRouterParam, readBody, setResponseHeader, setResponseStatus,
  requireUserSession: async (event: Parameters<typeof getHeader>[0]) => {
    if (getHeader(event, "cookie") !== "test-session=valid") throw createError({ status: 401 });
    return { user: { id: "owner" } };
  },
});

const mcp = (await import("../middleware/mcp")).default;
const keyList = (await import("../api/user/mcp-keys/index")).default;
const keyDetails = (await import("../api/user/mcp-keys/[id]")).default;
const router = createRouter()
  .use("/mcp", mcp)
  .use("/api/user/mcp-keys", keyList)
  .use("/api/user/mcp-keys/:id", keyDetails)
  .use("/dav/**", defineEventHandler(handleDav));
const app = createApp();
app.use(router);
const request = toWebHandler(app);
const profile = { id: "owner", name: "Owner", createdAt: 1 };

test("external WebDAV refuses empty, failing and mixed private DNS answers before fetching", async () => {
  for (const lookup of [
    async () => [],
    async () => { throw new Error("resolver unavailable"); },
    async () => ["1.1.1.1", "192.168.10.5"],
    async () => ["203.0.113.1"],
  ]) {
    const driver = new WebDavDriver("dav", {
      endpoint: "https://storage.example", username: "test", password: "test", lookup,
    }, async () => assert.fail("request reached the transport"));
    await assert.rejects(driver.head("file.txt"), /DNS (?:addresses|lookup failed)|private or reserved/);
  }
  let requests = 0;
  await assert.rejects(safeFetch(async () => {
    requests++;
    return new Response(null, { status: 302, headers: { location: "https://media.example/file" } });
  }, "https://storage.example/file", {}, {
    crossOrigin: "strip",
    lookup: async host => [host === "storage.example" ? "1.1.1.1" : "127.0.0.1"],
  }), /private or reserved/);
  assert.equal(requests, 1);
});

test("Workers DNS checks both address families and fails closed on a resolver error", async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "WebSocketPair");
  Object.defineProperty(globalThis, "WebSocketPair", { value: class {}, configurable: true });
  const origins: string[] = [];
  const types = new Set<string>();
  t.mock.method(globalThis, "fetch", async (input: URL) => {
    origins.push(input.origin);
    const type = input.searchParams.get("type")!;
    types.add(type);
    return Response.json(type === "1"
      ? { Status: 0, Answer: [{ type: 1, data: "1.1.1.1" }] }
      : { Status: 2 });
  });
  try {
    await assert.rejects(safeFetch(async () => assert.fail("request reached the transport"),
      "https://storage.example/file"), /DNS lookup failed/);
    assert.deepEqual(types, new Set(["1", "28"]));
    assert.deepEqual([...new Set(origins)], [
      "https://cloudflare-dns.com",
      "https://dns.google",
      "https://dns.adguard-dns.com",
    ]);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "WebSocketPair", descriptor);
    else Reflect.deleteProperty(globalThis, "WebSocketPair");
  }
});

test("DAV route, object IDs and R2 preserve Unicode and a literal encoded-separator name", async () => {
  const relative = "说明/100% %2F %5C.txt";
  const href = hrefFor(relative);
  const objectPath = "files/" + davRelPath(href);
  assert.equal(objectPath, "files/" + relative);
  assert.equal(idToPath(pathToId(objectPath)), objectPath);
  const objects = new Map<string, Uint8Array>();
  const r2 = new R2Driver("primary", {
    async get(path) { return objects.get(decodeURIComponent(path)) ?? null; },
    async put(path, bytes) { objects.set(decodeURIComponent(path), bytes as Uint8Array); },
    async del(path) { objects.delete(decodeURIComponent(path)); },
    async head(path) {
      const value = objects.get(decodeURIComponent(path));
      return value ? { size: value.byteLength } : null;
    },
  });
  await r2.put(objectPath, Uint8Array.of(42), {});
  assert.deepEqual([...objects.keys()], [objectPath]);
  assert.deepEqual(await new Response((await r2.get(objectPath))?.body).arrayBuffer(), Uint8Array.of(42).buffer);
  const check = (path: string) => request(new Request("https://folder.example" + path, { method: "OPTIONS" }));
  assert.equal((await check(href)).status, 200);
  for (const path of ["/dav/a%2Fb", "/dav/a%5Cb", "/dav/a%00b", "/dav/%2efolder/secret", "/dav/.trash/secret"]) {
    assert.ok([400, 404].includes((await check(path)).status), path);
  }
  assert.equal((await check("/dav/%252efolder/notes")).status, 200);
  assert.throws(() => assertObjectName("sub/file"));
  assert.throws(() => assertObjectName("sub\\file"));
  assert.equal(assertObjectName("notes%2F旧"), "notes%2F旧");
});

test("MCP middleware enforces permissions while signed-in routes reveal a single key", async (t) => {
  const kv = new MemoryKv();
  const listing = t.mock.method(kv, "keys");
  setKvOverride(kv);
  process.env.NUXT_STORAGE_SECRET = "independent-test-secret-for-mcp";
  const readValue = "mcp-read-test-token-with-32-characters";
  const writeValue = "mcp-write-test-token-with-32-characters";
  const legacyValue = "mcp-legacy-test-token-with-32-characters";
  try {
    const readKey = await createMcpKey("Read", readValue);
    const writeKey = await createMcpKey("Write", writeValue, undefined, "file-write");
    const { permission: _, ...legacyKey } = await createMcpKey("Legacy", legacyValue);
    await setJson(keys.user(profile.id), {
      ...profile, schemaVersion: 1, updatedAt: 1, mcpKeys: [legacyKey],
    });
    await bucketRepository.create({ id: "b", name: "files", userId: profile.id, size: 0, count: 0, createdAt: 1 });

    const authenticate = (value: string) => request(new Request("https://folder.example/mcp", {
      method: "POST",
      headers: { "x-api-key": value, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    }));
    const index = "credential-index:owner:mcp";
    assert.equal(await kv.get(index), null);
    assert.equal(await kv.get(`credential:owner:mcp:${legacyKey.id}`), null);
    assert.equal((await authenticate(legacyValue)).status, 200);
    await userRepository.changeMcpKeys(profile.id, rows => [...rows, readKey]);
    assert.equal((await authenticate(readValue)).status, 200);
    await userRepository.changeMcpKeys(profile.id, rows => [...rows, writeKey]);
    assert.deepEqual(await kv.get(index), [legacyKey.id, readKey.id, writeKey.id]);

    const call = async (value: string, name: string, args: object = {}) => {
      const response = await request(new Request("https://folder.example/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${value}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      }));
      assert.equal(response.status, 200);
      return (await response.json()).result;
    };
    assert.equal((await call(readValue, "webdav_status")).isError, undefined);
    const readWrite = await call(readValue, "file_rename", { id: "missing", name: "other" });
    assert.match(readWrite.content[0].text, /does not have permission/);
    const permittedWrite = await call(writeValue, "file_rename", { id: "missing", name: "other" });
    assert.match(permittedWrite.content[0].text, /File or folder not found/);
    const blockedDav = await call(writeValue, "webdav_password_list");
    assert.match(blockedDav.content[0].text, /does not have permission/);
    assert.equal((await call(legacyValue, "webdav_password_list")).isError, undefined);

    const listUrl = "https://folder.example/api/user/mcp-keys";
    const headers = { cookie: "test-session=valid" };
    const listed = await request(new Request(listUrl, { headers }));
    assert.equal(listed.status, 200);
    const { keys: rows } = await listed.json();
    assert.deepEqual(new Set(rows.map((row: { permission: string }) => row.permission)),
      new Set(["file-read", "file-write", "credential-admin"]));
    assert.ok(rows.every((row: Record<string, unknown>) => row.mask && !("key" in row) && !("verifier" in row)));
    const detailUrl = listUrl + "/" + readKey.id;
    assert.equal((await request(new Request(detailUrl))).status, 401);
    const detail = await request(new Request(detailUrl, { headers }));
    assert.equal(detail.headers.get("cache-control"), "no-store");
    assert.deepEqual(await detail.json(), { key: readValue });

    const posted = await request(new Request(listUrl, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ note: "Scoped", permission: "file-write" }),
    }));
    assert.equal(posted.status, 200);
    const created = (await posted.json()).keys.find((row: { note: string }) => row.note === "Scoped");
    assert.equal(created.permission, "file-write");
    assert.equal(created.key, undefined);
    const patched = await request(new Request(detailUrl, {
      method: "PATCH",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    }));
    assert.equal(patched.status, 200);
    const changed = (await patched.json()).keys.find((row: { id: string }) => row.id === readKey.id);
    assert.equal(changed.enabled, false);
    assert.equal(changed.key, undefined);
    assert.equal((await authenticate(readValue)).status, 401);
    assert.equal((await authenticate(writeValue)).status, 200);

    const legacyUrl = listUrl + "/" + legacyKey.id;
    const disabled = await request(new Request(legacyUrl, {
      method: "PATCH",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    }));
    assert.equal(disabled.status, 200);
    assert.equal(await kv.get(`credential:owner:mcp:${legacyKey.id}`), null);
    assert.equal((await authenticate(legacyValue)).status, 401);
    for (const url of [detailUrl, legacyUrl]) {
      assert.equal((await request(new Request(url, { method: "DELETE", headers }))).status, 200);
    }
    assert.equal((await authenticate(readValue)).status, 401);
    assert.equal((await authenticate(legacyValue)).status, 401);
    assert.equal((await authenticate(writeValue)).status, 200);
    assert.deepEqual(await kv.get(index), [writeKey.id, created.id]);
    assert.deepEqual((await userRepository.get(profile.id))?.mcpKeys?.map(row => row.id).sort(),
      [writeKey.id, created.id].sort());
    assert.equal(listing.mock.callCount(), 0);
  } finally {
    setKvOverride(null);
    delete process.env.NUXT_STORAGE_SECRET;
  }
});

test("credential indexes seed on user creation and preserve an addition visible after the change snapshot", async (t) => {
  const kv = new MemoryKv();
  setKvOverride(kv);
  t.after(() => setKvOverride(null));
  const dav = { id: "initial", note: "Initial", createdAt: 1, enabled: true, hash: "test-hash" };
  const mcpKey = await createMcpKey("Initial", undefined, "test-storage-secret");
  await userRepository.create({ ...profile, davCredentials: [dav], mcpKeys: [mcpKey] });
  const index = "credential-index:owner:dav";
  assert.deepEqual(await kv.get(index), [dav.id]);
  assert.deepEqual(await kv.get("credential-index:owner:mcp"), [mcpKey.id]);
  assert.deepEqual((await userRepository.get(profile.id))?.mcpKeys, [mcpKey]);
  assert.deepEqual((await userRepository.getDavUser(profile.id))?.davCredentials, [dav]);

  const concurrent = { ...dav, id: "concurrent", createdAt: 2 };
  const set = kv.set.bind(kv);
  t.mock.method(kv, "set", async (key: string, value: unknown, opts?: { ttl?: number }) => {
    if (key === "credential:owner:dav:initial") {
      await set("credential:owner:dav:concurrent", concurrent);
      await set(index, [dav.id, concurrent.id]);
    }
    await set(key, value, opts);
  });
  const added = { ...dav, id: "added", createdAt: 3 };
  await userRepository.changeDavCredentials(profile.id, rows => [{ ...rows[0], note: "Edited" }, added]);
  assert.deepEqual(await kv.get(index), [dav.id, concurrent.id, added.id]);
  assert.deepEqual((await userRepository.getDavUser(profile.id))?.davCredentials?.map(row => row.id),
    [dav.id, concurrent.id, added.id]);
  await userRepository.changeDavCredentials(profile.id, rows => rows.filter(row => row.id !== dav.id));
  assert.deepEqual(await kv.get(index), [concurrent.id, added.id]);
  // A stale index and credential write from another isolate cannot undo revocation.
  await set(index, [dav.id, concurrent.id, added.id]);
  await set("credential:owner:dav:initial", dav);
  assert.deepEqual((await userRepository.getDavUser(profile.id))?.davCredentials, [concurrent, added]);
});

test("storage and MCP verification survive rotation, and migration writes the current key ID", async () => {
  const previous = "test-old-session-password-used-for-encryption";
  const current = "test-independent-storage-encryption-secret";
  const value = "mcp-rotation-test-token-with-32-characters";
  const oldPacked = await encryptSecret("mount password", previous);
  const legacyPacked = ["v1", ...oldPacked.split(".").slice(2)].join(".");
  const { verifierKeyId: _, ...legacyKey } = await createMcpKey("Old", value, previous);
  process.env.NUXT_STORAGE_SECRET = current;
  process.env.NUXT_SESSION_PASSWORD = "rotated-test-session-password";
  process.env.NUXT_STORAGE_SECRET_PREVIOUS = JSON.stringify([previous]);
  try {
    assert.equal(await decryptSecret(legacyPacked), "mount password");
    assert.equal(await decryptSecret(oldPacked), "mount password");
    assert.equal(findMcpKey([legacyKey], value)?.id, legacyKey.id);
    const migrated = await reencryptSecret(legacyPacked);
    const newKey = await reencryptMcpKey(legacyKey);
    delete process.env.NUXT_STORAGE_SECRET_PREVIOUS;
    assert.equal(migrated.split(".").slice(0, 2).join("."), `v2.${storageKeyId(current)}`);
    assert.equal(await decryptSecret(migrated), "mount password");
    assert.equal(newKey.verifierKeyId, storageKeyId(current));
    assert.equal(findMcpKey([newKey], value)?.id, legacyKey.id);
  } finally {
    delete process.env.NUXT_STORAGE_SECRET;
    delete process.env.NUXT_SESSION_PASSWORD;
    delete process.env.NUXT_STORAGE_SECRET_PREVIOUS;
  }
});

test("a stale profile write cannot undo MCP deletion or DAV disable", async () => {
  const kv = new MemoryKv();
  setKvOverride(kv);
  try {
    const mcpKey = await createMcpKey("Old", undefined, "test-storage-secret");
    const legacy = {
      ...profile, schemaVersion: 1, updatedAt: 1, mcpKeys: [mcpKey],
      davCredentials: [{ id: "dav", note: "Old", createdAt: 1, enabled: true, hash: "test-hash" }],
    };
    await setJson(keys.user(profile.id), legacy);
    const stale = await kv.get<typeof legacy>(keys.user(profile.id));
    await Promise.all([
      userRepository.changeMcpKeys(profile.id, () => []),
      userRepository.changeDavCredentials(profile.id, rows => rows.map(row => ({ ...row, enabled: false }))),
    ]);
    // Commit the snapshot read by a different isolate before credential changes.
    await kv.set(keys.user(profile.id), { ...stale, locale: "zh-CN" });
    const result = await userRepository.get(profile.id);
    assert.equal(result?.locale, "zh-CN");
    assert.deepEqual(result?.mcpKeys, []);
    assert.equal(result?.davCredentials?.[0].enabled, false);
  } finally {
    setKvOverride(null);
  }
});
