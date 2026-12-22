import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { MemoryKv } from "../storage/memory";
import { setKvOverride } from "../storage/kv";
import { MemoryDriver } from "../storage/drivers/memory";
import { clearDriverCache, setDriverOverride } from "../storage/drivers";
import { userRepository } from "../repositories/user";
import { bucketRepository } from "../repositories/bucket";
import { keys } from "../storage/keys";
import { setJson } from "../storage/kv";
import { sha256Hex } from "./password";
import {
  DAV_ALLOW,
  DAV_CORS_ALLOWED_HEADERS,
  DAV_CORS_EXPOSED_HEADERS,
  applyDavCors,
  davCorsOrigin,
  davCorsPreflight,
  handleDav,
} from "./webdav";
import { cleanPath, getFileType } from "../../shared/utils/helper";
import {
  allowedExtensions,
  fileTypes,
  fileIcons,
  validTextFiles,
} from "../../shared/utils/constants";
import { moveBlob, copyBlob } from "./blob";

const ALLOWED_ORIGIN = "https://auth.oonn.me";

// Same Nitro stubs as dav-acceptance.test.ts, plus case-insensitive response
// header reads (the middleware layer relies on the Vary merge).
function installGlobals() {
  const g = globalThis as any;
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
  g.getResponseHeader = (event: any, name: string) => {
    const key = Object.keys(event.resHeaders).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? event.resHeaders[key] : undefined;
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
};

function makeEvent(opts: Opts) {
  const headers = new Headers(opts.headers);
  if (opts.auth !== false) {
    headers.set("authorization", "Basic " + Buffer.from("ada:password123").toString("base64"));
  }
  return {
    method: opts.method,
    path: opts.path,
    headers,
    body: opts.body,
    status: 200,
    resHeaders: {} as Record<string, string>,
  };
}

function header(res: { headers: Record<string, string> }, name: string) {
  const key = Object.keys(res.headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? res.headers[key] : undefined;
}

// Mirrors server/middleware/dav.ts: preflight short-circuit, then handleDav
// with the CORS headers applied on both the success and the error path.
async function dav(opts: Opts) {
  const event = makeEvent(opts);
  try {
    if (davCorsPreflight(event)) {
      return { status: event.status, headers: event.resHeaders, body: "" };
    }
    const body = await handleDav(event);
    applyDavCors(event);
    return { status: event.status, headers: event.resHeaders, body };
  } catch (err: any) {
    applyDavCors(event);
    return {
      status: err.statusCode ?? err.status ?? 500,
      headers: event.resHeaders,
      body: undefined as unknown,
      error: err,
    };
  }
}

const split = (value: string | undefined) =>
  (value ?? "").split(",").map((part) => part.trim()).filter(Boolean);

describe("DAV CORS allow list", () => {
  const primary = new MemoryDriver("primary");

  before(async () => {
    process.env.NUXT_STORAGE_SECRET = "dav-cors-storage-secret";
    clearDriverCache();
    setDriverOverride("primary", primary);
    await setJson(keys.owner(), "owner");
    await userRepository.create({ id: "owner", name: "Owner", createdAt: 1 });
    await setJson(keys.user("owner"), {
      schemaVersion: 1,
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

  it("matches the allow list exactly, without wildcards or suffix matching", () => {
    assert.equal(davCorsOrigin(ALLOWED_ORIGIN), ALLOWED_ORIGIN);
    assert.equal(davCorsOrigin(" https://auth.oonn.me "), ALLOWED_ORIGIN);
    for (const origin of [
      undefined,
      null,
      "",
      "*",
      "https://evil.example",
      "https://auth.oonn.me.evil.example",
      "https://evil-auth.oonn.me",
      "http://auth.oonn.me",
      "https://auth.oonn.me:8443",
      "HTTPS://AUTH.OONN.ME",
    ]) {
      assert.equal(davCorsOrigin(origin as any), null, `expected null for ${origin}`);
    }
  });

  it("answers an allow-listed preflight with 204 and the full header set, no auth", async () => {
    for (const mount of ["/dav", "/webdav"]) {
      const res = await dav({
        method: "OPTIONS",
        path: `${mount}/backup.json`,
        auth: false,
        headers: {
          origin: ALLOWED_ORIGIN,
          "access-control-request-method": "PUT",
          "access-control-request-headers": "authorization,content-type,if-none-match",
        },
      });
      assert.equal(res.status, 204, mount);
      assert.equal(header(res, "access-control-allow-origin"), ALLOWED_ORIGIN);
      assert.ok(!("access-control-allow-credentials" in res.headers));
      const methods = split(header(res, "access-control-allow-methods"));
      for (const method of ["OPTIONS", "GET", "HEAD", "PUT", "DELETE", "MKCOL", "COPY", "MOVE", "PROPFIND"]) {
        assert.ok(methods.includes(method), `${mount} allows ${method}`);
      }
      assert.equal(header(res, "access-control-allow-methods"), DAV_ALLOW);
      const allowed = split(header(res, "access-control-allow-headers"));
      for (const name of [
        "Authorization",
        "Content-Type",
        "Depth",
        "If-None-Match",
        "If-Match",
        "Destination",
        "Overwrite",
      ]) {
        assert.ok(allowed.includes(name), `${mount} allows header ${name}`);
      }
      assert.equal(header(res, "access-control-allow-headers"), DAV_CORS_ALLOWED_HEADERS.join(", "));
      assert.equal(header(res, "access-control-max-age"), "86400");
      const vary = split(header(res, "vary"));
      assert.ok(vary.includes("Origin"));
      assert.ok(vary.includes("Access-Control-Request-Method"));
      assert.ok(vary.includes("Access-Control-Request-Headers"));
    }
  });

  it("never sends Access-Control-Allow-* for a preflight from another origin", async () => {
    for (const origin of ["https://evil.example", "https://auth.oonn.me.evil.example", "*"]) {
      const res = await dav({
        method: "OPTIONS",
        path: "/dav/backup.json",
        auth: false,
        headers: { origin, "access-control-request-method": "PUT" },
      });
      assert.equal(res.status, 200, `${origin} falls through to the plain OPTIONS`);
      assert.equal(header(res, "access-control-allow-origin"), undefined);
      assert.equal(header(res, "access-control-allow-methods"), undefined);
      assert.equal(header(res, "access-control-allow-headers"), undefined);
      assert.equal(header(res, "access-control-max-age"), undefined);
    }
  });

  it("keeps the plain OPTIONS behaviour for an allow-listed origin without a request-method", async () => {
    const res = await dav({
      method: "OPTIONS",
      path: "/dav",
      auth: false,
      headers: { origin: ALLOWED_ORIGIN },
    });
    assert.equal(res.status, 200);
    assert.equal(header(res, "access-control-allow-methods"), undefined);
    assert.equal(res.headers.DAV, "1");
  });

  it("adds ACAO, Vary and Expose-Headers to successful real requests", async () => {
    const body = `cors-roundtrip-${Date.now()}`;
    const put = await dav({
      method: "PUT",
      path: "/dav/cors-probe.txt",
      body,
      headers: { origin: ALLOWED_ORIGIN, "content-type": "text/plain", "if-none-match": "*" },
    });
    assert.equal(put.status, 201);
    assert.equal(header(put, "access-control-allow-origin"), ALLOWED_ORIGIN);
    assert.equal(header(put, "access-control-allow-credentials"), undefined);
    assert.ok(split(header(put, "vary")).includes("Origin"));
    const exposed = split(header(put, "access-control-expose-headers"));
    for (const name of ["Content-Length", "ETag", "DAV", "Allow", "Retry-After"]) {
      assert.ok(exposed.includes(name), `exposes ${name}`);
    }
    assert.equal(header(put, "access-control-expose-headers"), DAV_CORS_EXPOSED_HEADERS.join(", "));

    const get = await dav({ method: "GET", path: "/dav/cors-probe.txt", headers: { origin: ALLOWED_ORIGIN } });
    assert.equal(get.status, 200);
    assert.equal(header(get, "access-control-allow-origin"), ALLOWED_ORIGIN);
    assert.ok(split(header(get, "vary")).includes("Origin"));
    assert.ok(split(header(get, "access-control-expose-headers")).includes("ETag"));

    const propfind = await dav({
      method: "PROPFIND",
      path: "/dav/",
      headers: { origin: ALLOWED_ORIGIN, depth: "0" },
    });
    assert.equal(propfind.status, 207);
    assert.equal(header(propfind, "access-control-allow-origin"), ALLOWED_ORIGIN);

    const del = await dav({ method: "DELETE", path: "/dav/cors-probe.txt", headers: { origin: ALLOWED_ORIGIN } });
    assert.equal(del.status, 204);
    assert.equal(header(del, "access-control-allow-origin"), ALLOWED_ORIGIN);
  });

  it("keeps CORS headers on error responses so the page can read the real status", async () => {
    const unauth = await dav({
      method: "GET",
      path: "/dav/missing.txt",
      auth: false,
      headers: { origin: ALLOWED_ORIGIN },
    });
    assert.equal(unauth.status, 401);
    assert.equal(header(unauth, "access-control-allow-origin"), ALLOWED_ORIGIN);
    assert.ok(split(header(unauth, "vary")).includes("Origin"));
    assert.ok(split(header(unauth, "access-control-expose-headers")).includes("Retry-After"));

    const missing = await dav({ method: "GET", path: "/dav/nope.txt", headers: { origin: ALLOWED_ORIGIN } });
    assert.equal(missing.status, 404);
    assert.equal(header(missing, "access-control-allow-origin"), ALLOWED_ORIGIN);

    await dav({ method: "PUT", path: "/dav/precondition.txt", body: "one", headers: { origin: ALLOWED_ORIGIN } });
    const conflict = await dav({
      method: "PUT",
      path: "/dav/precondition.txt",
      body: "two",
      headers: { origin: ALLOWED_ORIGIN, "if-none-match": "*" },
    });
    assert.equal(conflict.status, 412);
    assert.equal(header(conflict, "access-control-allow-origin"), ALLOWED_ORIGIN);
    assert.ok(split(header(conflict, "vary")).includes("Origin"));
  });

  it("sends no CORS headers on DAV requests from another origin", async () => {
    const res = await dav({
      method: "GET",
      path: "/dav/",
      headers: { origin: "https://evil.example" },
    });
    assert.equal(res.status, 200);
    assert.equal(header(res, "access-control-allow-origin"), undefined);
    assert.equal(header(res, "access-control-expose-headers"), undefined);
  });

  it("leaves non-DAV paths without CORS", async () => {
    for (const path of ["/api/files", "/api/storage", "/", "/_dav", "/davx/a.txt"]) {
      const res = await dav({
        method: "OPTIONS",
        path,
        auth: false,
        headers: { origin: ALLOWED_ORIGIN, "access-control-request-method": "PUT" },
      });
      assert.equal(header(res, "access-control-allow-origin"), undefined, path);
      assert.equal(header(res, "access-control-allow-methods"), undefined, path);
    }
  });

  it("does not overwrite an existing file when If-None-Match is *", async () => {
    const path = "/dav/if-none-match.txt";
    const created = await dav({ method: "PUT", path, body: "first", headers: { "if-none-match": "*" } });
    assert.equal(created.status, 201);
    const blocked = await dav({ method: "PUT", path, body: "second", headers: { "if-none-match": "*" } });
    assert.equal(blocked.status, 412);
    const read = await dav({ method: "GET", path });
    assert.equal(read.status, 200);
    const bytes = read.body instanceof ReadableStream ? read.body : undefined;
    if (bytes) {
      const reader = bytes.getReader();
      const chunks: Uint8Array[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value!);
      }
      assert.equal(new TextDecoder().decode(Buffer.concat(chunks)), "first");
    }
    // A conditional PUT without the precondition still overwrites, as before.
    const overwritten = await dav({ method: "PUT", path, body: "third" });
    assert.equal(overwritten.status, 204);
  });

  it("does not change the Vary header of ordinary responses", async () => {
    const res = await dav({ method: "GET", path: "/dav/" });
    assert.equal(header(res, "vary"), undefined);
  });
});
