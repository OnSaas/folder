import assert from "node:assert/strict";
import { test } from "node:test";
import { OPENLIST_HEAD_FALLBACK_MAX_PAGES, OPENLIST_HEAD_FALLBACK_PER_PAGE, OpenListDriver } from "./openlist";
import { MemoryDriver } from "./memory";
import { transferObject } from "../../utils/transfer";
import { listSourcePage } from "../../sync/engine";
import { getStoredDriver, setDriverOverride, clearDriverCache } from "./index";
import { MemoryKv } from "../memory";
import { setKvOverride } from "../kv";
import { saveStorageFromBody, toPublicStorage } from "../../utils/storages";
import { decryptSecret } from "../../utils/storage-secret";
import type { SyncJob } from "../types";

const endpoint = "https://1.1.1.1/openlist";
const file = { name: "文 件%.txt", size: 5, is_dir: false, modified: "2026-01-01T00:00:00Z" };
const ok = (data?: unknown) => Response.json({ code: 200, message: "success", data });
const error = (code: number, message: string) => Response.json({ code, message });
const route = (req: Request) => new URL(req.url).pathname.replace("/openlist/api/", "");
const mockFetch = (handler: (req: Request) => Response | Promise<Response>) =>
  ((req: Request) => handler(req)) as typeof fetch;

test("probes, logs in, paginates, reads metadata, relays Range and uploads encoded paths", async () => {
  const calls: string[] = [];
  const driver = new OpenListDriver("test", { endpoint, rootPrefix: "/drive/", username: "user", password: "pass" },
    mockFetch(async (req) => {
      const current = route(req);
      calls.push(current);
      if (current === "/file") {
        assert.equal(req.headers.get("authorization"), null);
        assert.equal(req.headers.get("range"), "bytes=1-3");
        return new Response("ell", { status: 206, headers: { "content-type": "text/plain" } });
      }
      if (current === "public/settings") {
        assert.equal(req.method, "GET");
        assert.equal(req.headers.get("authorization"), null);
        return ok({});
      }
      if (current === "auth/login") {
        assert.equal(req.method, "POST");
        assert.deepEqual(await req.json(), { username: "user", password: "pass" });
        return ok({ token: "session" });
      }
      assert.equal(req.headers.get("authorization"), "session");
      if (current === "fs/list") {
        const input = await req.json();
        assert.deepEqual(input, { path: "/drive", password: "", refresh: false, page: input.page, per_page: 1 });
        return ok({ content: [file], total: 2 });
      }
      if (current === "fs/get") {
        assert.deepEqual(await req.json(), { path: `/drive/${file.name}` });
        return ok({ ...file, raw_url: "https://8.8.8.8/file" });
      }
      assert.equal(current, "fs/put");
      assert.equal(req.method, "PUT");
      assert.equal(req.headers.get("file-path"), encodeURIComponent(`/drive/${file.name}`));
      assert.equal(req.headers.get("content-length"), "5");
      assert.equal(await req.text(), "hello");
      return ok();
    }));
  assert.deepEqual(await driver.test(), { ok: true });
  const first = await driver.list("", { limit: 1 });
  assert.equal(first.cursor, "2");
  assert.equal(first.items[0]?.path, file.name);
  assert.equal((await driver.list("", { cursor: first.cursor, limit: 1 })).cursor, undefined);
  assert.equal((await driver.head(file.name))?.updatedAt, Date.parse(file.modified));
  const result = await driver.get(file.name, { range: { start: 1, end: 3 } });
  assert.equal(result?.meta.size, 5);
  assert.equal(await new Response(result?.body).text(), "ell");
  assert.equal((await driver.put(file.name, new Response("hello").body!, {})).size, 5);
  assert.equal(await driver.quota(), null);
  assert.equal(calls.filter((call) => call === "auth/login").length, 1);
});

test("uses a supplied token for writes and waits for an asynchronous move before renaming", async () => {
  const calls: [string, unknown][] = [];
  const driver = new OpenListDriver("test", { endpoint, token: "direct", rootPrefix: "drive" },
    mockFetch(async (req) => {
      assert.equal(req.headers.get("authorization"), "direct");
      const current = route(req);
      calls.push([current, req.body ? await req.json() : null]);
      if (current === "fs/get") return error(404, "not found");
      if (current === "fs/move") return ok({ tasks: [{ id: "move-1", state: 1 }] });
      if (current === "task/move/info") {
        assert.equal(new URL(req.url).searchParams.get("tid"), "move-1");
        return ok({ id: "move-1", state: 2 });
      }
      return ok();
    }));
  await driver.mkdir("target");
  await driver.move("a/old", "a/new");
  await driver.move("a/new", "target/renamed");
  await driver.copy("target/renamed", "b/renamed");
  await driver.delete("b/renamed");
  assert.deepEqual(calls, [
    ["fs/mkdir", { path: "/drive/target" }],
    ["fs/rename", { path: "/drive/a/old", name: "new" }],
    ["fs/get", { path: "/drive/target/renamed" }],
    ["fs/move", { src_dir: "/drive/a", dst_dir: "/drive/target", names: ["new"] }],
    ["task/move/info", null],
    ["fs/rename", { path: "/drive/target/new", name: "renamed" }],
    ["fs/copy", { src_dir: "/drive/target", dst_dir: "/drive/b", names: ["renamed"] }],
    ["fs/remove", { dir: "/drive/b", names: ["renamed"] }],
  ]);
  await assert.rejects(driver.delete(""), /inside the OpenList root/);
  await assert.rejects(driver.head("../outside"), /Invalid OpenList path/);
});

test("maps 5xx OpenList upload and mkdir envelopes to 502", async () => {
  const zip = new Uint8Array(3_743_456);
  const driver = new OpenListDriver("test", { endpoint, rootPrefix: "drive", token: "direct" },
    mockFetch(async (req) => {
      if (route(req) === "fs/put") {
        assert.equal(req.method, "PUT");
        assert.equal(req.headers.get("file-path"), encodeURIComponent("/drive/Folder/backup.zip"));
        assert.equal(req.headers.get("content-length"), String(zip.byteLength));
        assert.equal((await req.arrayBuffer()).byteLength, zip.byteLength);
      } else {
        assert.equal(route(req), "fs/mkdir");
        assert.deepEqual(await req.json(), { path: "/drive/Folder" });
      }
      return error(500, "Internal server error");
    }));
  const failure = { statusCode: 502, message: "OpenList could not complete the request: Internal server error" };
  await assert.rejects(driver.put("Folder/backup.zip", new Response(zip).body!, { contentType: "application/zip" }), failure);
  await assert.rejects(driver.mkdir("Folder"), failure);
});

test("replays an expired upload once after login and handles token-only expiration", async () => {
  const uploads: string[] = [];
  let logins = 0;
  let expireAgain = false;
  const fetchImpl = mockFetch(async (req) => {
    if (route(req) === "auth/login") return ok({ token: `fresh-${++logins}` });
    assert.equal(route(req), "fs/put");
    uploads.push(await req.text());
    return expireAgain || req.headers.get("authorization") === "expired" ? error(401, "expired") : ok();
  });
  const credentials = { endpoint, token: "expired", username: "user", password: "pass" };
  const driver = new OpenListDriver("test", credentials, fetchImpl);
  await driver.put("test", new Response("file").body!, {});
  assert.deepEqual(uploads, ["file", "file"]);
  assert.equal(logins, 1);
  expireAgain = true;
  await assert.rejects(driver.put("test", new TextEncoder().encode("again"), {}), { statusCode: 401 });
  assert.equal(logins, 2);
  assert.deepEqual(uploads.slice(2), ["again", "again"]);
  const tokenOnly = new OpenListDriver("direct", { endpoint, token: "expired" }, fetchImpl);
  await assert.rejects(tokenOnly.put("test", new Uint8Array(), {}), { statusCode: 401 });
  assert.equal(logins, 2);
});

test("handles OpenList envelope errors and rejects unsafe download locations", async () => {
  const driver = new OpenListDriver("test", { endpoint, token: "token" }, mockFetch(async (req) => {
    assert.equal(route(req), "fs/get");
    const { path } = await req.json();
    if (path === "/missing") return error(500, "failed to get object: object not found");
    if (path === "/denied") return error(403, "sensitive upstream message");
    return ok({ ...file, raw_url: "https://127.0.0.1/private" });
  }));
  assert.equal(await driver.head("missing"), null);
  await assert.rejects(driver.head("denied"), { statusCode: 403, message: /account permissions/ });
  await assert.rejects(driver.get("private"), /Could not reach the OpenList download/);
});

test("reports sanitized fetch exceptions for API requests and downloads", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const detail = "Too many subrequests by single Worker invocation";
  const driver = new OpenListDriver("test", { endpoint, username: "user", password: "my-password" },
    mockFetch((req) => {
      if (route(req) === "auth/login") return ok({ token: "my-session-token" });
      if (route(req) === "fs/get" && logged.mock.callCount()) {
        return ok({ ...file, raw_url: "https://8.8.8.8/file?token=download-signature" });
      }
      throw new TypeError(`${detail}\n\x00my-password my-session-token ${req.url} ${"x".repeat(500)}`);
    }));
  for (const [stage, operation] of [
    ["fs/get", () => driver.head("file")],
    ["download", () => driver.get("file")],
  ] as const) {
    await assert.rejects(operation, {
      statusCode: 502,
      message: new RegExp(`\\(${stage} after [0-9]+ms\\): TypeError: ${detail} \\[redacted\\] \\[redacted\\]`),
    });
    const [label, fields] = logged.mock.calls.at(-1)!.arguments as unknown as [string, Record<string, unknown>];
    assert.equal(label, "OpenList fetch failed");
    assert.equal(fields.stage, stage);
    assert.equal(fields.endpointHost, "1.1.1.1");
    assert.equal(fields.errorName, "TypeError");
    assert.equal(typeof fields.elapsedMs, "number");
    const errorMessage = String(fields.errorMessage);
    assert.ok(errorMessage.startsWith(detail));
    assert.ok(errorMessage.length <= 300);
    assert.doesNotMatch(errorMessage, /my-password|my-session-token|download-signature|[\p{Cc}]/u);
  }
  assert.equal(logged.mock.callCount(), 2);
});

test("recovers head metadata from the parent listing when fs/get returns a server error", async () => {
  const poison = "2fa_backup_2025-12-24T16-03-06-060Z.json";
  const listed = {
    name: poison, size: 42, is_dir: false, modified: "2026-01-02T00:00:00Z", hashinfo: "etag-1",
  };
  const calls: string[] = [];
  const driver = new OpenListDriver("test", { endpoint, token: "direct", rootPrefix: "oonn" },
    mockFetch(async (req) => {
      const current = route(req);
      calls.push(current);
      const body = await req.json();
      if (current === "fs/get") {
        assert.equal(body.path, `/oonn/Cloudflare-2FA-Generator/${poison}`);
        return error(500, "Internal server error");
      }
      assert.equal(current, "fs/list");
      assert.equal(body.path, "/oonn/Cloudflare-2FA-Generator");
      assert.equal(body.per_page, OPENLIST_HEAD_FALLBACK_PER_PAGE);
      assert.equal(body.refresh, false);
      if (body.page === 1) return ok({ content: [{ ...listed, name: "other.txt" }], total: 201 });
      assert.equal(body.page, 2);
      return ok({ content: [listed], total: 201 });
    }));
  const meta = await driver.head(`Cloudflare-2FA-Generator/${poison}`);
  assert.equal(meta?.path, `Cloudflare-2FA-Generator/${poison}`);
  assert.equal(meta?.size, 42);
  assert.equal(meta?.isDir, false);
  assert.equal(meta?.etag, "etag-1");
  assert.equal(meta?.updatedAt, Date.parse(listed.modified));
  assert.deepEqual(calls, ["fs/get", "fs/list", "fs/list"]);
  await assert.rejects(driver.get(`Cloudflare-2FA-Generator/${poison}`), {
    statusCode: 502,
    message: "OpenList could not complete the request: Internal server error",
  });
  assert.equal(calls.filter((call) => call === "fs/list").length, 2);
});

test("treats a server error as missing when the parent listing does not contain the name", async () => {
  const calls: string[] = [];
  const driver = new OpenListDriver("test", { endpoint, token: "direct" }, mockFetch(async (req) => {
    calls.push(route(req));
    const body = await req.json();
    if (route(req) === "fs/get") return error(500, "Internal server error");
    assert.equal(body.page, 1);
    assert.equal(body.per_page, OPENLIST_HEAD_FALLBACK_PER_PAGE);
    return ok({ content: [{ ...file, name: "other.txt" }], total: 1 });
  }));
  assert.equal(await driver.head("dir/missing.txt"), null);
  assert.deepEqual(calls, ["fs/get", "fs/list"]);
});

test("rethrows the original fs/get server error when the parent list fails or exceeds the page cap", async () => {
  const original = { statusCode: 502, message: "OpenList could not complete the request: Internal server error" };
  const failingList = new OpenListDriver("test", { endpoint, token: "direct" }, mockFetch(async (req) => {
    const body = await req.json();
    if (route(req) === "fs/get") {
      assert.equal(body.path, "/poison.json");
      return error(500, "Internal server error");
    }
    return error(500, "list exploded");
  }));
  await assert.rejects(failingList.head("poison.json"), original);

  const calls: number[] = [];
  const capped = new OpenListDriver("test", { endpoint, token: "direct" }, mockFetch(async (req) => {
    const body = await req.json();
    if (route(req) === "fs/get") return error(500, "Internal server error");
    calls.push(body.page);
    return ok({ content: [{ ...file, name: "other.txt" }], total: 10_000 });
  }));
  await assert.rejects(capped.head("dir/poison.json"), original);
  assert.deepEqual(calls, Array.from({ length: OPENLIST_HEAD_FALLBACK_MAX_PAGES }, (_, index) => index + 1));
});

test("does not list the parent for auth failures or a not-found envelope", async () => {
  const calls: string[] = [];
  const driver = new OpenListDriver("test", { endpoint, token: "direct" }, mockFetch(async (req) => {
    calls.push(route(req));
    const { path } = await req.json();
    if (path === "/missing") return error(500, "failed to get object: object not found");
    if (path === "/denied") return error(401, "token expired");
    return error(403, "forbidden");
  }));
  assert.equal(await driver.head("missing"), null);
  assert.equal(await driver.get("missing"), null);
  await assert.rejects(driver.head("denied"), { statusCode: 401 });
  await assert.rejects(driver.head("forbidden"), { statusCode: 403 });
  assert.deepEqual(calls, ["fs/get", "fs/get", "fs/get", "fs/get"]);
});

test("list and head include the OpenList S3 error detail from a 500 envelope", async () => {
  const detail = "S3 Error [Unauthorized]: Unauthorized (status 401)";
  const driver = new OpenListDriver("test", { endpoint, token: "direct" }, mockFetch(() => error(500, detail)));
  const expected = { statusCode: 502, message: `OpenList could not complete the request: ${detail}` };
  await assert.rejects(driver.list(""), expected);
  await assert.rejects(driver.head("file"), expected);
});

test("cleans and limits error detail and redacts echoed credentials", async () => {
  const driver = new OpenListDriver("test", { endpoint, token: "direct", password: "secret" },
    mockFetch(() => error(403, `Denied\r\n\x00direct\tsecret ${"x".repeat(500)}`)));
  const expectedDetail = `Denied [redacted] [redacted] ${"x".repeat(500)}`.slice(0, 300);
  await assert.rejects(driver.put("file", new Uint8Array(), {}), {
    statusCode: 403,
    message: `OpenList denied this operation (403). Check the account permissions: ${expectedDetail}`,
  });
});

test("keeps the original error text when the upstream detail is missing, blank, or redundant", async () => {
  const message = "OpenList could not complete the request";
  for (const detail of [undefined, " \n ", message]) {
    const driver = new OpenListDriver("test", { endpoint, token: "direct" },
      mockFetch(() => Response.json({ code: 500, message: detail })));
    await assert.rejects(driver.list(""), { statusCode: 502, message });
  }
});

test("includes login failure detail and keeps the credentials test classification", async () => {
  const driver = new OpenListDriver("test", { endpoint, username: "user", password: "secret" },
    mockFetch((req) => route(req) === "public/settings" ? ok() : error(400, "Invalid password")));
  await assert.rejects(driver.list(""), {
    statusCode: 401,
    message: "OpenList credentials are invalid or the token has expired: Invalid password",
  });
  assert.deepEqual(await driver.test(), { ok: false, message: "credentials" });
});

test("preserves the conflict mapping and detail for an OpenList 500 envelope", async () => {
  const driver = new OpenListDriver("test", { endpoint, token: "direct" },
    mockFetch(() => error(500, "file already exists")));
  await assert.rejects(driver.put("file", new Uint8Array(), {}), {
    statusCode: 409,
    message: "An OpenList file or directory already exists at the destination: file already exists",
  });
});

test("sync source scan resumes through nested directories and leaves mount listing shallow", async () => {
  const driver = new OpenListDriver("source", { endpoint, token: "direct" }, mockFetch(async (req) => {
    const { path } = await req.json();
    const content = path === "/" ? [{ ...file, name: "dir", size: 0, is_dir: true }] : [file];
    return ok({ content, total: content.length });
  }));
  setDriverOverride("source", driver);
  try {
    assert.deepEqual((await driver.list("")).items.map((item) => item.path), ["dir"]);
    const job = { sourceStorageId: "source", sourcePrefix: "" } as SyncJob;
    const first = await listSourcePage(job, undefined);
    assert.deepEqual(first.items, []);
    assert.ok(first.nextCursor);
    const second = await listSourcePage(job, first.nextCursor);
    assert.deepEqual(second.items.map((item) => item.path), [`dir/${file.name}`]);
    assert.equal(second.nextCursor, undefined);
  } finally {
    clearDriverCache();
  }
});

test("resumes legacy OpenList page numbers and bounds files per scan step", async () => {
  const entries = Array.from({ length: 14 }, (_, index) => ({ ...file, name: `file-${index}` }));
  const driver = new OpenListDriver("source", { endpoint, token: "direct" }, mockFetch(async (req) => {
    const { page, per_page: perPage } = await req.json();
    assert.equal(page, 2);
    assert.equal(perPage, 200);
    return ok({ content: entries, total: 214 });
  }));
  const first = await driver.listRecursive("", { cursor: '[{"path":"","cursor":"2"}]', limit: 12 });
  assert.equal(first.items.length, 12);
  assert.ok(first.cursor);
  const second = await driver.listRecursive("", { cursor: first.cursor, limit: 12 });
  assert.deepEqual([...first.items, ...second.items].map(({ path }) => path), entries.map(({ name }) => name).sort());
  assert.equal(second.cursor, undefined);
});

test("saves encrypted credentials in memory KV and keeps them out of public storage responses", async () => {
  const original = process.env.NUXT_STORAGE_SECRET;
  process.env.NUXT_STORAGE_SECRET = "local-openlist-test-key";
  setKvOverride(new MemoryKv());
  try {
    const rec = await saveStorageFromBody({
      type: "openlist", name: "OpenList", mountPath: "openlist", endpoint,
      rootPrefix: "/drive", username: "account", password: "password-here", token: "token-here",
    });
    assert.match(rec.secret || "", /^v2\.[a-f0-9]{32}\./);
    assert.deepEqual(JSON.parse(await decryptSecret(rec.secret!)), {
      username: "account", password: "password-here", token: "token-here",
    });
    assert.deepEqual(toPublicStorage(rec).config, { endpoint, rootPrefix: "/drive" });
    assert.doesNotMatch(JSON.stringify(toPublicStorage(rec)), /account|password-here|token-here|v1\./);
    assert.equal((await getStoredDriver(rec.id)).type, "openlist");
    assert.equal((await saveStorageFromBody({ name: "Edited" }, rec)).secret, rec.secret);
  } finally {
    clearDriverCache();
    setKvOverride(null);
    if (original === undefined) delete process.env.NUXT_STORAGE_SECRET;
    else process.env.NUXT_STORAGE_SECRET = original;
  }
});

test("copies file content into and out of OpenList using the transfer workflow", async () => {
  let uploaded: ArrayBuffer | undefined;
  const driver = new OpenListDriver("remote", { endpoint, token: "direct", rootPrefix: "drive" },
    mockFetch(async (req) => {
      if (route(req) === "fs/put") {
        assert.equal(decodeURIComponent(req.headers.get("file-path") || ""), "/drive/sub/file.txt");
        uploaded = await req.arrayBuffer();
        return ok();
      }
      if (route(req) === "fs/get") {
        assert.deepEqual(await req.json(), { path: "/drive/sub/file.txt" });
        return uploaded ? ok({ ...file, raw_url: "https://8.8.8.8/file" }) : error(404, "not found");
      }
      assert.equal(route(req), "/file");
      return new Response(uploaded, { headers: { "content-type": "text/plain" } });
    }));
  const local = new MemoryDriver();
  await local.put("before", new TextEncoder().encode("hello"), { contentType: "text/plain" });
  assert.equal((await transferObject(local, driver, "before", "sub/file.txt")).verified, true);
  assert.equal((await transferObject(driver, local, "sub/file.txt", "after")).verified, true);
  assert.equal(await new Response((await local.get("after"))?.body).text(), "hello");
});
