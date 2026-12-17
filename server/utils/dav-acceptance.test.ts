import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { MemoryKv } from "../storage/memory";
import { setKvOverride } from "../storage/kv";
import { MemoryDriver } from "../storage/drivers/memory";
import {
  clearDriverCache,
  setDriverOverride,
} from "../storage/drivers";
import { userRepository } from "../repositories/user";
import { bucketRepository } from "../repositories/bucket";
import { keys } from "../storage/keys";
import { setJson } from "../storage/kv";
import { sha256Hex } from "./password";
import { davSettings, generateDavCredential } from "./dav-credentials";
import { listPendingFileEvents } from "./file-events";
import { handleDav, DAV_MAX_PUT_BYTES, assertSafeRelPath } from "./webdav";
import { cleanPath, getFileType } from "../../shared/utils/helper";
import {
  allowedExtensions,
  fileTypes,
  fileIcons,
  validTextFiles,
} from "../../shared/utils/constants";
import { moveBlob, copyBlob } from "./blob";
import { changeRetentionRule } from "./retention";
import { fileRepository } from "../repositories/file";

// Nitro stubs: run the real handleDav against MemoryKv + MemoryDriver.
function installGlobals() {
  const g = globalThis as any;
  // db.ts / helper.ts rely on Nitro auto-imports for these shared helpers
  g.cleanPath = cleanPath;
  g.getFileType = getFileType;
  g.allowedExtensions = allowedExtensions;
  g.fileTypes = fileTypes;
  g.fileIcons = fileIcons;
  g.validTextFiles = validTextFiles;
  g.moveBlob = moveBlob;
  g.copyBlob = copyBlob;
  g.createError = (opts: any) => {
    const err: any = new Error(opts?.message || "error");
    err.statusCode = opts?.status;
    err.status = opts?.status;
    return err;
  };
  g.getMethod = (event: any) => event.method;
  g.getRequestURL = (event: any) => new URL(`https://dav.test${event.path}`);
  g.getHeader = (event: any, name: string) =>
    event.headers.get(name) ?? event.headers.get(name.toLowerCase()) ?? undefined;
  g.setResponseHeader = (event: any, name: string, value: string) => {
    event.resHeaders[name] = String(value);
  };
  g.setStatus = () => {};
  g.setResponseStatus = (event: any, status: number) => {
    event.status = status;
  };
  g.readRawBody = async (event: any) => event.body ?? undefined;
  g.getRequestIP = () => "127.0.0.1";
  g.getCookie = () => undefined;
  g.useEvent = () => ({ headers: new Headers(), path: "/" });
}

installGlobals();

const kv = new MemoryKv();
setKvOverride(kv);

type Opts = {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: Uint8Array | string;
  auth?: boolean;
  credentials?: string;
  ip?: string;
};

function makeEvent(opts: Opts) {
  const headers = new Headers(opts.headers);
  if (opts.auth !== false) {
    headers.set(
      "authorization",
      "Basic " + Buffer.from(opts.credentials ?? "ada:password123").toString("base64")
    );
  }
  if (opts.ip) headers.set("cf-connecting-ip", opts.ip);
  return {
    method: opts.method,
    path: opts.path,
    headers,
    body: opts.body,
    status: 200,
    resHeaders: {} as Record<string, string>,
  };
}

async function dav(opts: Opts) {
  const event = makeEvent(opts);
  try {
    const body = await handleDav(event);
    return { status: event.status, headers: event.resHeaders, body };
  } catch (err: any) {
    return {
      status: err.statusCode ?? err.status ?? 500,
      headers: event.resHeaders,
      body: undefined as unknown,
      error: err,
    };
  }
}

async function readBody(result: Awaited<ReturnType<typeof dav>>) {
  if (result.body instanceof ReadableStream) {
    const reader = result.body.getReader();
    const chunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    const size = chunks.reduce((n, c) => n + c.byteLength, 0);
    const out = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }
  return result.body;
}

const text = (bytes: unknown) =>
  bytes instanceof Uint8Array ? new TextDecoder().decode(bytes) : String(bytes ?? "");

describe("S1/P1 dual-path WebDAV", () => {
  const primary = new MemoryDriver("primary");

  before(async () => {
    process.env.NUXT_STORAGE_SECRET = "dav-acceptance-storage-secret";
    clearDriverCache();
    setDriverOverride("primary", primary);
    await setJson(keys.owner(), "owner");
    await userRepository.create({ id: "owner", name: "Owner", createdAt: 1 });
    await userRepository.update({
      id: "owner",
      name: "Owner",
      createdAt: 1,
      davUsername: "ada",
      davPasswordHash: await sha256Hex("password123"),
      davPassword: null,
      updatedAt: 1,
    } as any);
    await bucketRepository.create({
      id: "bkt",
      name: "files",
      userId: "owner",
      size: 0,
      count: 0,
      createdAt: 1,
      updatedAt: 1,
    });
  });

  it("serves OPTIONS on both mounts with honest capabilities", async () => {
    for (const mount of ["/dav", "/webdav"]) {
      const res = await dav({ method: "OPTIONS", path: mount, auth: false });
      assert.equal(res.status, 200);
      assert.equal(res.headers["DAV"], "1");
      assert.equal(res.headers["Allow"], "OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, COPY, MOVE, PROPFIND");
      assert.ok(!("WWW-Authenticate" in res.headers));
    }
  });

  it("migrates a legacy SHA-256 password and preserves access under the legacy and system usernames", async () => {
    for (const path of ["/dav", "/webdav"]) {
      for (const username of ["ada", "owner"]) {
        const res = await dav({ method: "PROPFIND", path, credentials: `${username}:password123` });
        assert.equal(res.status, 207);
      }
    }
    const stored = await userRepository.get("owner");
    assert.ok(stored);
    assert.equal(stored.davCredentials?.[0]?.id, "default");
    assert.equal("davPasswordHash" in stored, false);
    assert.equal("davPassword" in stored, false);
  });

  it("migrates a plaintext password into a slow hash without storing plaintext", async () => {
    const original = await userRepository.get("owner");
    assert.ok(original);
    await setJson(keys.user("owner"), { ...original, davCredentials: undefined, davPassword: "old-secret" });
    try {
      const res = await dav({ method: "PROPFIND", path: "/webdav", credentials: "ada:old-secret" });
      assert.equal(res.status, 207);
      const stored = await userRepository.get("owner");
      assert.ok(stored);
      assert.equal("davPassword" in stored, false);
      assert.match(stored.davCredentials?.[0]?.hash ?? "", /^pbkdf2\$sha256\$/);
      assert.ok(!JSON.stringify(stored).includes("old-secret"));
    } finally {
      await setJson(keys.user("owner"), original);
    }
  });

  it("authenticates with either generated password on both mounts and honors disable, enable and delete", async () => {
    const first = await generateDavCredential("Laptop");
    const second = await generateDavCredential("Backup");
    await Promise.all([first, second].map(({ credential }) =>
      userRepository.changeDavCredentials("owner", (credentials) => [...credentials, credential])
    ));

    const check = async (password: string, status: number) => {
      for (const path of ["/dav", "/webdav"]) {
        const res = await dav({ method: "PROPFIND", path, credentials: `owner:${password}` });
        assert.equal(res.status, status);
      }
    };
    const stored = await userRepository.get("owner");
    assert.ok(stored);
    const settings = await davSettings(stored);
    for (const item of [first, second]) {
      assert.match(item.credential.encryptedPassword ?? "", /^v1\./);
      assert.equal(item.credential.hash, undefined);
      assert.ok(!JSON.stringify(stored).includes(item.password));
      assert.equal(JSON.stringify(settings).includes(item.password), false);
      assert.equal(settings.credentials.find((credential) => credential.id === item.credential.id)?.password, null);
      await check(item.password, 207);
    }

    for (const enabled of [false, true]) {
      await userRepository.changeDavCredentials("owner", (credentials) =>
        credentials.map((credential) => credential.id === first.credential.id ? { ...credential, enabled } : credential)
      );
      await check(first.password, enabled ? 207 : 401);
      await check(second.password, 207);
    }
    await userRepository.changeDavCredentials("owner", (credentials) =>
      credentials.filter((credential) => credential.id !== first.credential.id)
    );
    await check(first.password, 401);
    await check(second.password, 207);
  });

  it("runs retention from both PUT aliases and returns success after a failed trash move", async () => {
    const scope = { name: "files", userId: "owner" };
    for (const mount of ["/dav", "/webdav"]) {
      const prefix = `${mount}/keep-${mount.slice(1)}`;
      assert.equal((await dav({ method: "MKCOL", path: prefix })).status, 201);
      const old = await dav({ method: "PUT", path: `${prefix}/old.txt`, body: "old" });
      assert.equal(old.status, 201);
      const folder = await fileRepository.getByPath("files", `files/keep-${mount.slice(1)}`);
      assert.ok(folder);
      await changeRetentionRule(scope, { folderId: folder.id }, { keep: 1, enabled: true });
      assert.equal((await dav({ method: "PUT", path: `${prefix}/new.txt`, body: "new" })).status, 201);
      assert.equal((await dav({ method: "GET", path: `${prefix}/old.txt` })).status, 404);
      const originalGet = primary.get;
      primary.get = async (path, opts) => {
        if (path.endsWith("/new.txt")) throw new Error("injected driver failure");
        return originalGet.call(primary, path, opts);
      };
      try {
        assert.equal((await dav({ method: "PUT", path: `${prefix}/latest.txt`, body: "latest" })).status, 201);
      } finally {
        primary.get = originalGet;
      }
      assert.equal((await dav({ method: "GET", path: `${prefix}/latest.txt` })).status, 200);
      assert.equal((await dav({ method: "GET", path: `${prefix}/new.txt` })).status, 200);
    }
  });

  it("serves identical DAV content across both aliases", async () => {
    const folder = "测试目录";
    const enc = encodeURIComponent(folder);
    const files = [["index.html", "home"], ["笔记.txt", "notes"]];
    await dav({ method: "MKCOL", path: `/dav/${enc}` });
    for (const [name, content] of files) {
      const file = encodeURIComponent(name!);
      assert.equal((await dav({ method: "PUT", path: `/webdav/${enc}/${file}`, body: content })).status, 201);
      const short = await dav({ method: "GET", path: `/dav/${enc}/${file}` });
      const long = await dav({ method: "GET", path: `/webdav/${enc}/${file}` });
      assert.equal(short.status, long.status);
      assert.equal(short.headers["Content-Type"], long.headers["Content-Type"]);
      assert.equal(text(await readBody(short)), content);
      assert.equal(text(await readBody(long)), content);
    }
  });

  it("rejects unauthenticated requests with 401 + WWW-Authenticate", async () => {
    const res = await dav({ method: "PROPFIND", path: "/dav/", auth: false });
    assert.equal(res.status, 401);
    assert.match(res.headers["WWW-Authenticate"], /^Basic/);
  });

  it("rate-limits repeated bad credentials", async () => {
    for (let i = 0; i < 4; i++) {
      const event = makeEvent({ method: "PROPFIND", path: "/dav/" });
      event.headers.set(
        "authorization",
        "Basic " + Buffer.from("ada:wrong-password").toString("base64")
      );
      event.headers.set("cf-connecting-ip", "203.0.113.9");
      await assert.rejects(
        () => handleDav(event),
        (err: any) => err.statusCode === 401
      );
    }
    // 5th failure crosses the limit (5 failures / 15 min window)
    const fifth = await dav({
      method: "PROPFIND",
      path: "/dav/",
      auth: false,
      headers: {
        "cf-connecting-ip": "203.0.113.9",
        authorization: "Basic " + Buffer.from("ada:wrong-password").toString("base64"),
      },
    });
    assert.equal(fifth.status, 429);
    // even valid credentials are refused while limited
    const limited = await dav({
      method: "PROPFIND",
      path: "/dav/",
      headers: { "cf-connecting-ip": "203.0.113.9" },
    });
    assert.equal(limited.status, 429);
  });

  it("PUT via /dav with Chinese dir + encoded path returns 201 (no redirect)", async () => {
    const body = new TextEncoder().encode("hello dav");
    const res = await dav({
      method: "PUT",
      path: "/dav/%E6%99%AE%E9%80%9A%E6%B5%8B%E8%AF%95/a%20b.txt",
      body,
      headers: { "content-type": "text/plain" },
    });
    assert.equal(res.status, 201);
  });

  it("PUT via /webdav with a Chinese filename returns 201", async () => {
    const body = new TextEncoder().encode("中文内容");
    const res = await dav({
      method: "PUT",
      path: "/webdav/%E6%96%87%E6%A1%A3.txt",
      body,
      headers: { "content-type": "text/plain" },
    });
    assert.equal(res.status, 201);
  });

  it("PROPFIND hrefs use the mount prefix actually accessed", async () => {
    const davRes = await dav({
      method: "PROPFIND",
      path: "/dav/",
      headers: { depth: "1" },
    });
    assert.equal(davRes.status, 207);
    const davXml = text(davRes.body);
    assert.match(davXml, /<D:href>\/dav\/<\/D:href>/);
    assert.match(davXml, /%E6%99%AE%E9%80%9A%E6%B5%8B%E8%AF%95\//);
    assert.ok(!davXml.includes("/webdav/"), "/dav PROPFIND must not emit /webdav hrefs");

    const webdavRes = await dav({
      method: "PROPFIND",
      path: "/webdav/",
      headers: { depth: "1" },
    });
    assert.equal(webdavRes.status, 207);
    const webdavXml = text(webdavRes.body);
    assert.match(webdavXml, /<D:href>\/webdav\/<\/D:href>/);
    assert.match(webdavXml, /%E6%96%87%E6%A1%A3\.txt/);
    assert.ok(!webdavXml.includes("<D:href>/dav/"), "/webdav PROPFIND must not emit /dav hrefs");
  });

  it("files written via one mount are visible via the other (same tree)", async () => {
    const cross = await dav({
      method: "GET",
      path: "/webdav/%E6%99%AE%E9%80%9A%E6%B5%8B%E8%AF%95/a%20b.txt",
    });
    assert.equal(cross.status, 200);
    assert.equal(text(await readBody(cross)), "hello dav");

    const cross2 = await dav({ method: "GET", path: "/dav/%E6%96%87%E6%A1%A3.txt" });
    assert.equal(cross2.status, 200);
    assert.equal(text(await readBody(cross2)), "中文内容");
  });

  it("serves Range requests with 206 and rejects unsatisfiable ranges", async () => {
    const partial = await dav({
      method: "GET",
      path: "/dav/%E6%96%87%E6%A1%A3.txt",
      headers: { range: "bytes=0-2" },
    });
    assert.equal(partial.status, 206);
    assert.match(partial.headers["Content-Range"], /^bytes 0-2\/12$/);
    const sliced = await readBody(partial);
    assert.ok(sliced instanceof Uint8Array);
    assert.equal(sliced.byteLength, 3);
    assert.equal(text(sliced), "中");

    const suffix = await dav({
      method: "GET",
      path: "/dav/%E6%96%87%E6%A1%A3.txt",
      headers: { range: "bytes=-4" },
    });
    assert.equal(suffix.status, 206);
    const suffixBytes = await readBody(suffix);
    assert.equal((suffixBytes as Uint8Array).byteLength, 4);

    const bad = await dav({
      method: "GET",
      path: "/dav/%E6%96%87%E6%A1%A3.txt",
      headers: { range: "bytes=999-" },
    });
    assert.equal(bad.status, 416);
    assert.equal(bad.headers["Content-Range"], "bytes */12");
  });

  it("rejects overwrite of the same or a descendant DAV target before trashing", async () => {
    await dav({ method: "MKCOL", path: "/dav/copy-guards" });
    await dav({ method: "MKCOL", path: "/dav/copy-guards/descendant" });
    await dav({ method: "PUT", path: "/dav/copy-guards/descendant/body.txt", body: "keep me" });
    const before = await fileRepository.listTrash("owner");
    for (const method of ["COPY", "MOVE"]) {
      for (const destination of ["/webdav/copy-guards/", "/dav/copy-guards/descendant"]) {
        const response = await dav({ method, path: "/dav/copy-guards", headers: { destination, overwrite: "T" } });
        assert.equal(response.status, 409);
      }
    }
    assert.equal((await dav({ method: "GET", path: "/dav/copy-guards/descendant/body.txt" })).status, 200);
    assert.deepEqual(await fileRepository.listTrash("owner"), before);
  });

  it("MOVE with cross-mount Destination renames into the same tree", async () => {
    const res = await dav({
      method: "MOVE",
      path: "/dav/%E6%96%87%E6%A1%A3.txt",
      headers: {
        destination: "https://dav.test/webdav/%E6%96%87%E6%A1%A32.txt",
        overwrite: "T",
      },
    });
    assert.equal(res.status, 201);

    const moved = await dav({ method: "GET", path: "/webdav/%E6%96%87%E6%A1%A32.txt" });
    assert.equal(moved.status, 200);
    assert.equal(text(await readBody(moved)), "中文内容");

    const gone = await dav({ method: "GET", path: "/dav/%E6%96%87%E6%A1%A3.txt" });
    assert.equal(gone.status, 404);
  });

  it("COPY with a path-form Destination on the other mount works", async () => {
    const res = await dav({
      method: "COPY",
      path: "/webdav/%E6%99%AE%E9%80%9A%E6%B5%8B%E8%AF%95/a%20b.txt",
      headers: { destination: "/dav/%E6%99%AE%E9%80%9A%E6%B5%8B%E8%AF%95/copy.txt" },
    });
    assert.equal(res.status, 201);
    const copy = await dav({
      method: "GET",
      path: "/dav/%E6%99%AE%E9%80%9A%E6%B5%8B%E8%AF%95/copy.txt",
    });
    assert.equal(copy.status, 200);
    assert.equal(text(await readBody(copy)), "hello dav");
    // source still present
    const src = await dav({
      method: "GET",
      path: "/dav/%E6%99%AE%E9%80%9A%E6%B5%8B%E8%AF%95/a%20b.txt",
    });
    assert.equal(src.status, 200);
  });

  it("MKCOL and DELETE work across mounts", async () => {
    const mkcol = await dav({ method: "MKCOL", path: "/dav/%E6%96%B0%E7%9B%AE%E5%BD%95" });
    assert.equal(mkcol.status, 201);
    assert.equal(mkcol.headers["Location"], "/dav/%E6%96%B0%E7%9B%AE%E5%BD%95/");

    const listed = await dav({
      method: "PROPFIND",
      path: "/webdav/%E6%96%B0%E7%9B%AE%E5%BD%95",
      headers: { depth: "0" },
    });
    assert.equal(listed.status, 207);
    assert.match(text(listed.body), /<D:href>\/webdav\/%E6%96%B0%E7%9B%AE%E5%BD%95\/<\/D:href>/);

    const put = await dav({
      method: "PUT",
      path: "/webdav/%E6%96%B0%E7%9B%AE%E5%BD%95/inside.txt",
      body: "x",
    });
    assert.equal(put.status, 201);

    const del = await dav({ method: "DELETE", path: "/dav/%E6%96%B0%E7%9B%AE%E5%BD%95" });
    assert.equal(del.status, 204);
    const gone = await dav({
      method: "PROPFIND",
      path: "/webdav/%E6%96%B0%E7%9B%AE%E5%BD%95",
      headers: { depth: "0" },
    });
    assert.equal(gone.status, 404);
  });

  it("rejects traversal, bad encoding, cross-host Destination, oversized PUT and LOCK", async () => {
    // traversal segments can never leave the bucket tree: the URL layer
    // normalizes dot segments, and assertSafeRelPath rejects raw ones
    const traversal = await dav({
      method: "PUT",
      path: "/dav/%2e%2e/etc/passwd",
      body: "x",
    });
    assert.ok([200, 201].includes(traversal.status));
    const inside = await dav({ method: "GET", path: "/dav/etc/passwd" });
    assert.equal(inside.status, 200, "traversal PUT must land inside the bucket tree");

    // raw traversal segments are rejected before any storage access
    assert.throws(() => assertSafeRelPath("a/../b"));
    assert.throws(() => assertSafeRelPath("a/./b"));

    const badEncoding = await dav({ method: "GET", path: "/dav/%zz" });
    assert.equal(badEncoding.status, 400);

    const crossHost = await dav({
      method: "MOVE",
      path: "/dav/%E6%96%87%E6%A1%A32.txt",
      headers: { destination: "https://evil.example/dav/x.txt" },
    });
    assert.equal(crossHost.status, 502);

    const oversized = await dav({
      method: "PUT",
      path: "/dav/big.bin",
      headers: { "content-length": String(DAV_MAX_PUT_BYTES + 1) },
      body: "x",
    });
    assert.equal(oversized.status, 413);

    const locked = await dav({ method: "LOCK", path: "/dav/", body: "" });
    assert.equal(locked.status, 405);
    const proppatch = await dav({ method: "PROPPATCH", path: "/dav/", body: "" });
    assert.equal(proppatch.status, 405);
  });

  it("persisted recoverable change events for DAV writes", async () => {
    const pending = await listPendingFileEvents();
    const byPath = new Map(pending.map((e) => [e.path, e]));
    const put = byPath.get("files/普通测试/a b.txt");
    assert.ok(put, "expected put event for the /dav upload");
    assert.equal(put.op, "put");
    assert.equal(put.source, "dav:/dav");
    assert.equal(put.size, 9);

    const putWeb = byPath.get("files/文档.txt");
    assert.ok(putWeb, "expected put event for the /webdav upload");
    assert.equal(putWeb.source, "dav:/webdav");

    const moved = byPath.get("files/文档2.txt");
    assert.ok(moved, "expected move event");
    assert.equal(moved.op, "move");
    assert.equal(moved.previousPath, "files/文档.txt");

    const copied = byPath.get("files/普通测试/copy.txt");
    assert.ok(copied, "expected copy event");
    assert.equal(copied.op, "copy");
    assert.equal(copied.previousPath, "files/普通测试/a b.txt");

    const deleted = byPath.get("files/新目录");
    assert.ok(deleted, "expected delete event for the removed folder");
    assert.equal(deleted.op, "delete");

    // every event carries an idempotency key
    for (const event of pending) {
      assert.ok(event.idempotencyKey.length > 0);
      assert.equal(event.status, "pending");
      assert.ok(event.createdAt > 0);
    }
  });
});
