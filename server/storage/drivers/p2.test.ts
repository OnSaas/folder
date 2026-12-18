import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { MemoryDriver } from "./memory";
import { R2Driver, type BlobBackend } from "./r2";
import { S3Driver } from "./s3";
import { WebDavDriver } from "./webdav";
import { OneDriveDriver } from "./onedrive";
import { GDriveDriver } from "./gdrive";
import type { DriverCaps, StorageDriver } from "./types";
import { MemoryKv } from "../memory";
import { setKvOverride } from "../kv";
import { assertSafeUrl, safeFetch, isPrivateIp, UnsafeUrlError } from "../../utils/ssrf";
import { transferObject } from "../../utils/transfer";
import { toPublicStorage, assertStorageEnabled } from "../../utils/storages";
import { storageRepository } from "../../repositories/storage";
import { SCHEMA_VERSION } from "../types";
import { MemorySyncStore } from "../../sync/store";
import { setSyncStoreOverride } from "../../sync/runtime";

// Minimal Nitro stubs so API handlers and utils that call createError work.
const g = globalThis as any;
g.defineEventHandler = (fn: any) => fn;
g.createError = (opts: any) => {
  const err: any = new Error(opts?.message || "error");
  err.statusCode = opts?.status;
  err.status = opts?.status;
  return err;
};

const kv = new MemoryKv();
setKvOverride(kv);

function fakeBlob(): BlobBackend {
  const store = new Map<string, Uint8Array>();
  return {
    async get(path) {
      return store.get(path) ?? null;
    },
    async put(path, body) {
      const bytes =
        body instanceof Uint8Array ? body : new Uint8Array(body as ArrayBuffer);
      store.set(path, bytes);
    },
    async del(path) {
      store.delete(path);
    },
    async head(path) {
      const bytes = store.get(path);
      if (!bytes) return null;
      return { size: bytes.byteLength, httpEtag: `"${bytes.byteLength}"` };
    },
  };
}

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("P2 driver capability model", () => {
  const CAP_KEYS: (keyof DriverCaps)[] = [
    "list", "range", "move", "copy", "mkdir",
    "presignGet", "presignPut", "multipart",
    "checksum", "quota", "deltaList", "resumeUpload",
  ];

  it("every driver declares the full caps matrix", () => {
    const drivers: StorageDriver[] = [
      new MemoryDriver("m"),
      new R2Driver("primary", fakeBlob()),
      new S3Driver("s", {
        endpoint: "https://1.1.1.1", region: "auto", bucket: "b",
        accessKeyId: "a", secretAccessKey: "s",
      }, async () => jsonRes({})),
      new WebDavDriver("w", { endpoint: "https://dav.example.com", username: "u", password: "p" }, async () => jsonRes({})),
      new OneDriveDriver("o", { clientId: "c", clientSecret: "s", refreshToken: "r" }, async () => jsonRes({})),
      new GDriveDriver("g", { clientId: "c", clientSecret: "s", refreshToken: "r" }, async () => jsonRes({})),
    ];
    for (const driver of drivers) {
      for (const key of CAP_KEYS) {
        assert.equal(typeof driver.caps[key], "boolean", `${driver.type} caps.${key} must be boolean`);
      }
    }
  });

  it("caps truthfully gate optional methods", () => {
    const mem = new MemoryDriver("m");
    assert.equal(mem.caps.checksum, true);
    assert.equal(typeof mem.checksum, "function");
    assert.equal(mem.caps.quota, true);
    assert.equal(typeof mem.quota, "function");
    assert.equal(mem.caps.deltaList, false);
    assert.equal(mem.caps.resumeUpload, false);
    const r2 = new R2Driver("primary", fakeBlob());
    assert.equal(r2.caps.quota, false);
    assert.equal(r2.caps.deltaList, false);
    assert.equal(typeof r2.quota, "undefined");
    assert.equal(typeof r2.deltaList, "undefined");
  });

  it("memory driver checksum and quota work", async () => {
    const mem = new MemoryDriver("m");
    await mem.put("a.txt", new TextEncoder().encode("abc"), { size: 3 });
    assert.ok(await mem.checksum!("a.txt"));
    const q = await mem.quota!();
    assert.equal(q?.usedBytes, 3);
  });

  it("s3 move is copy+delete and checksum strips etag quotes", async () => {
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      calls.push(req.method);
      if (req.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-length": "5", etag: '"deadbeef"' } });
      }
      if (req.method === "PUT") return new Response("", { status: 200 });
      if (req.method === "DELETE") return new Response(null, { status: 204 });
      return new Response("", { status: 200 });
    };
    const driver = new S3Driver("s", {
      endpoint: "https://1.1.1.1", region: "auto", bucket: "b",
      accessKeyId: "a", secretAccessKey: "s",
    }, fetchImpl);
    assert.equal(driver.caps.move, true);
    await driver.move!("a.txt", "b.txt");
    assert.ok(calls.includes("PUT"));
    assert.ok(calls.includes("DELETE"));
    assert.equal(await driver.checksum!("a.txt"), "deadbeef");
  });

  it("uses the OneDrive recycle bin with a matching ETag and retains changed files", async () => {
    const received: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).hostname === "login.microsoftonline.com") return jsonRes({ access_token: "t" });
      assert.equal(request.method, "DELETE");
      const etag = request.headers.get("if-match") || "";
      received.push(etag);
      return new Response(null, { status: etag === '"current"' ? 204 : 412 });
    };
    const driver = new OneDriveDriver("o", { clientId: "c", clientSecret: "s", refreshToken: "r" }, fetchImpl);
    assert.equal(await driver.trashIfVersion("item.txt", '"historic"'), false);
    assert.equal(await driver.trashIfVersion("item.txt", '"current"'), true);
    assert.equal(await driver.trashIfVersion("item.txt", "*"), false);
    assert.deepEqual(received, ['"historic"', '"current"']);
  });

  it("onedrive and gdrive expose quota via their APIs", async () => {
    let oneDriveQuota: Record<string, number> = { used: 42, total: 1024, remaining: 970 };
    const odFetch: typeof fetch = async (input) => {
      const url = new URL(new Request(input).url);
      if (url.hostname === "login.microsoftonline.com") return jsonRes({ access_token: "t", expires_in: 3600 });
      if (url.searchParams.has("$select")) {
        return jsonRes({ quota: oneDriveQuota });
      }
      return jsonRes({});
    };
    const od = new OneDriveDriver("o", { clientId: "c", clientSecret: "s", refreshToken: "r" }, odFetch);
    const odQuota = await od.quota!();
    assert.deepEqual(odQuota, { usedBytes: 42, totalBytes: 1024, remainingBytes: 970 });
    for (const total of [undefined, 0, -1, Infinity]) {
      oneDriveQuota = { used: 0, remaining: -1, ...(total === undefined ? {} : { total }) };
      assert.deepEqual(await od.quota(), { usedBytes: 0, totalBytes: undefined, remainingBytes: undefined });
    }
    oneDriveQuota = { used: -1 };
    assert.equal(await od.quota(), null);

    let googleQuota: Record<string, string> = { usage: "7", limit: "15000000000" };

    const gdFetch: typeof fetch = async (input) => {
      const url = new URL(new Request(input).url);
      if (url.hostname === "oauth2.googleapis.com") return jsonRes({ access_token: "t", expires_in: 3600 });
      if (url.pathname === "/drive/v3/about") {
        return jsonRes({ storageQuota: googleQuota });
      }
      return jsonRes({});
    };
    const gd = new GDriveDriver("g", { clientId: "c", clientSecret: "s", refreshToken: "r" }, gdFetch);
    const gdQuota = await gd.quota!();
    assert.deepEqual(gdQuota, { usedBytes: 7, totalBytes: 15000000000 });
    for (const limit of [undefined, "0", "bogus", "Infinity"]) {
      googleQuota = { usage: "0", ...(limit === undefined ? {} : { limit }) };
      assert.deepEqual(await gd.quota(), { usedBytes: 0, totalBytes: undefined });
    }
    for (const usage of [undefined, "", "bogus", "-1", "Infinity"]) {
      googleQuota = usage === undefined ? {} : { usage };
      assert.equal(await gd.quota(), null);
    }
  });
});

describe("P2 cross-storage transfer safety", () => {
  it("retains the source when the driver has no atomic conditional delete", async () => {
    const src = new MemoryDriver("src");
    const dst = new MemoryDriver("dst");
    await src.put("box/a.txt", new TextEncoder().encode("payload"), { size: 7, contentType: "text/plain" });
    const copied = await transferObject(src, dst, "box/a.txt", "box/a.txt", "copy");
    assert.equal(copied.sourceDeleted, false);
    assert.ok(await src.head("box/a.txt"));
    assert.ok(await dst.head("box/a.txt"));
    const moved = await transferObject(src, dst, "box/a.txt", "box/b.txt", "move");
    assert.equal(moved.sourceDeleted, false);
    assert.ok(await src.head("box/a.txt"));
    assert.ok(await dst.head("box/b.txt"));
  });

  it("never deletes the source when the target put fails", async () => {
    const src = new MemoryDriver("src");
    await src.put("box/a.txt", new TextEncoder().encode("keep me"), { size: 7 });
    const dst = new MemoryDriver("dst");
    dst.put = async () => {
      throw new Error("remote exploded");
    };
    await assert.rejects(transferObject(src, dst, "box/a.txt", "box/b.txt", "move"), /exploded/);
    assert.ok(await src.head("box/a.txt"), "source must survive a failed copy");
  });

  it("never deletes the source when target verification fails", async () => {
    const src = new MemoryDriver("src");
    await src.put("box/a.txt", new TextEncoder().encode("12345"), { size: 5 });
    const dst = new MemoryDriver("dst");
    dst.put = async (path, body, opts) => {
      // write truncated content but keep declared size
      await MemoryDriver.prototype.put.call(dst, path, new TextEncoder().encode("12"), opts);
      return dst.head(path) as any;
    };
    await assert.rejects(transferObject(src, dst, "box/a.txt", "box/b.txt", "move"), /size mismatch/);
    assert.ok(await src.head("box/a.txt"), "source must survive a failed verification");
  });

  it("same-size corruption aborts transfer even without driver checksums", async () => {
    const src = new MemoryDriver("src");
    await src.put("box/a.txt", new TextEncoder().encode("12345"), { size: 5 });
    const dst = new MemoryDriver("dst");
    const origPut = dst.put.bind(dst);
    dst.put = async (path, body, opts) => {
      if (body instanceof ReadableStream) await new Response(body).arrayBuffer();
      const meta = await origPut(path, new TextEncoder().encode("99999"), opts);
      return meta;
    };
    await assert.rejects(transferObject(src, dst, "box/a.txt", "box/b.txt", "move"), /checksum mismatch|size mismatch/);
    assert.ok(await src.head("box/a.txt"));
  });

  it("rejects oversized files with 413 semantics", async () => {
    const src = new MemoryDriver("src");
    await src.put("box/big.bin", new Uint8Array(21 * 1024 * 1024), { size: 21 * 1024 * 1024 });
    const dst = new MemoryDriver("dst");
    await assert.rejects(transferObject(src, dst, "box/big.bin", "box/big.bin", "copy"), (err: any) => err.statusCode === 413);
  });
});

describe("P2 SSRF and redirect guard", () => {
  it("classifies private and metadata IPs", () => {
    for (const ip of ["127.0.0.1", "10.0.0.5", "192.168.1.1", "172.16.0.1", "169.254.169.254", "0.0.0.0", "::1", "fe80::1", "fd00::1"]) {
      assert.equal(isPrivateIp(ip), true, ip);
    }
    for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) {
      assert.equal(isPrivateIp(ip), false, ip);
    }
  });

  it("rejects private/metadata/loopback endpoints", async () => {
    for (const raw of [
      "http://169.254.169.254/latest/meta-data",
      "https://127.0.0.1:8080",
      "http://10.1.2.3/",
      "https://192.168.0.10/dav",
      "https://localhost/dav",
      "https://nas.local/dav",
      "http://[::1]/",
      "https://user:pass@evil.example.com/",
      "ftp://example.com/",
    ]) {
      await assert.rejects(assertSafeUrl(raw, { allowHttp: true }), UnsafeUrlError, raw);
    }
  });

  it("requires https unless allowHttp is set", async () => {
    await assert.rejects(assertSafeUrl("http://example.com"), UnsafeUrlError);
    await assertSafeUrl("http://example.com", { allowHttp: true });
    await assertSafeUrl("https://example.com");
  });

  it("blocks hostnames that resolve to private addresses (DNS rebinding)", async () => {
    const lookup = async () => ["192.168.1.20"];
    await assert.rejects(
      assertSafeUrl("https://rebind.example.com", { lookup }),
      /private or (?:metadata|reserved) address/
    );
    const okLookup = async () => ["93.184.216.34"];
    await assertSafeUrl("https://rebind.example.com", { lookup: okLookup });
  });

  it("denies cross-origin redirects for signed requests", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(null, { status: 302, headers: { location: "https://evil.example.com/x" } });
    await assert.rejects(
      safeFetch(fetchImpl, "https://s3.example.com/bucket/key", {}, { lookup: async () => ["93.184.216.34"] }),
      /Cross-origin redirect blocked/
    );
  });

  it("strips credentials when following a cross-origin redirect in strip mode", async () => {
    const seen: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      seen.push(`${req.url} auth=${req.headers.get("authorization") ?? "none"}`);
      if (req.url.startsWith("https://dav.example.com/")) {
        return new Response(null, { status: 302, headers: { location: "https://cdn.example.com/file" } });
      }
      return new Response("ok", { status: 200 });
    };
    const lookup = async () => ["93.184.216.34"];
    const res = await safeFetch(
      fetchImpl,
      "https://dav.example.com/file",
      { headers: { authorization: "Basic dXNlcjpwYXNz" } },
      { lookup, crossOrigin: "strip" }
    );
    assert.equal(res.status, 200);
    assert.match(seen[0], /auth=Basic/);
    assert.match(seen[1], /auth=none/, "redirected request must not carry credentials");
  });

  it("blocks redirects to private addresses", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
    await assert.rejects(
      safeFetch(fetchImpl, "https://dav.example.com/file", {}, { allowHttp: true, lookup: async () => ["93.184.216.34"] }),
      /private or (?:metadata|reserved) address/
    );
  });

  it("drivers refuse unsafe endpoints at construction time", () => {
    assert.throws(
      () => new WebDavDriver("w", { endpoint: "https://169.254.169.254", username: "u", password: "p" }),
      /private or metadata/
    );
    assert.throws(
      () => new S3Driver("s", {
        endpoint: "https://127.0.0.1:9000", region: "auto", bucket: "b", accessKeyId: "a", secretAccessKey: "s",
      }),
      /private or metadata/
    );
  });
});

describe("P2 storage connection management", () => {
  beforeEach(() => {
    kv.store.clear();
  });

  function makeRecord(overrides: Record<string, unknown> = {}) {
    return {
      schemaVersion: SCHEMA_VERSION,
      id: "st1",
      name: "Backup",
      type: "s3" as const,
      mountPath: "backup",
      readOnly: false,
      enabled: true,
      config: { endpoint: "https://s3.example.com", bucket: "b" },
      secret: "v1.encrypted",
      status: "ok" as const,
      createdAt: 1,
      updatedAt: 1,
      ...overrides,
    };
  }

  it("public payload scrubs sensitive config keys and never leaks secret", () => {
    const pub = toPublicStorage(makeRecord({
      config: { endpoint: "https://s3.example.com", password: "plain", refreshToken: "tok", region: "auto" },
    }));
    assert.equal(pub.enabled, true);
    assert.equal((pub.config as any).password, undefined);
    assert.equal((pub.config as any).refreshToken, undefined);
    assert.equal((pub.config as any).endpoint, "https://s3.example.com");
    assert.equal(JSON.stringify(pub).includes("v1.encrypted"), false);
    assert.equal((pub as any).secret, undefined);
    assert.equal(pub.hasSecret, true);
  });

  it("enabled defaults to true for legacy records without the field", () => {
    const legacy = makeRecord();
    delete (legacy as any).enabled;
    assert.equal(toPublicStorage(legacy).enabled, true);
    assert.doesNotThrow(() => assertStorageEnabled(legacy));
  });

  it("showInSidebar defaults to true for new and legacy records", () => {
    const legacy = makeRecord();
    delete (legacy as any).showInSidebar;
    assert.equal(toPublicStorage(legacy).showInSidebar, true);
    assert.equal(toPublicStorage(makeRecord({ showInSidebar: true })).showInSidebar, true);
    assert.equal(toPublicStorage(makeRecord({ showInSidebar: false })).showInSidebar, false);
  });

  it("disabled storage rejects access with 503", () => {
    assert.throws(() => assertStorageEnabled(makeRecord({ enabled: false })), (err: any) => err.statusCode === 503);
  });

  it("deleting a storage referenced by a sync job is rejected with 409", async () => {
    const deleteHandler = (await import("../../api/storages/[id].delete")).default as (event: any) => Promise<any>;
    const store = new MemorySyncStore();
    setSyncStoreOverride(store);
    try {
      await storageRepository.create(makeRecord());
      await store.saveJob({
        schemaVersion: SCHEMA_VERSION,
        id: "job1",
        name: "nightly",
        enabled: true,
        sourcePrefix: "",
        targetStorageId: "st1",
        targetPrefix: "backup",
        mode: "incremental",
        deletePolicy: "keep",
        conflict: "newer",
        excludes: [],
        schedule: { kind: "manual" },
        failedPaths: [],
        createdAt: 1,
        updatedAt: 1,
      });
      const event = { __params: { id: "st1" } };
      (globalThis as any).getRouterParams = (e: any) => e.__params;
      await assert.rejects(deleteHandler(event), (err: any) => err.statusCode === 409 && /job1/.test(err.message));
      assert.ok(await storageRepository.get("st1"), "record must survive a rejected delete");

      await store.deleteJob("job1");
      const res = await deleteHandler(event);
      assert.equal(res.ok, true);
      assert.equal(await storageRepository.get("st1"), null);
    } finally {
      setSyncStoreOverride(null);
    }
  });
});
