import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import {
  createApp,
  defineEventHandler as h3Handler,
  getHeader as h3GetHeader,
  getMethod as h3GetMethod,
  getRequestURL as h3GetRequestURL,
  getResponseHeader as h3GetResponseHeader,
  readRawBody as h3ReadRawBody,
  sendNoContent as h3SendNoContent,
  setResponseHeader as h3SetResponseHeader,
  setResponseStatus as h3SetResponseStatus,
  toWebHandler,
} from "h3";
import { MemoryKv } from "../storage/memory";
import { setKvOverride, setJson } from "../storage/kv";
import { MemoryDriver } from "../storage/drivers/memory";
import { clearDriverCache, setDriverOverride } from "../storage/drivers";
import { userRepository } from "../repositories/user";
import { bucketRepository } from "../repositories/bucket";
import { keys } from "../storage/keys";
import { sha256Hex } from "../utils/password";
import { cleanPath, getFileType } from "../../shared/utils/helper";
import {
  allowedExtensions,
  fileTypes,
  fileIcons,
  validTextFiles,
} from "../../shared/utils/constants";
import { moveBlob, copyBlob } from "../utils/blob";

const ALLOWED_ORIGIN = "https://auth.oonn.me";

// This file exercises the real server/middleware/dav.ts inside a real h3 app.
// The other DAV tests call handleDav and davCorsPreflight directly, so they
// could not see the 302 regression: the middleware returned bare `undefined`
// from the preflight branch, h3 kept running the page handlers and their
// sign-in redirect overwrote the 204. Only running the middleware as a layer
// in front of a downstream handler reproduces that.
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
  // Every h3 auto-import below is the real h3 export, not a hand-written
  // stand-in. Hand-written stubs assume the Node-friendly event shape: the old
  // `getRequestURL` did `new URL(event.req.url)`, which only works while
  // `event.req` is a fetch Request carrying an absolute URL. CI resolves h3
  // 1.15.11 (Nuxt 3's copy), where `event.req` is an `IncomingMessage` and
  // `.url` is `/dav/...`, so that stub threw ERR_INVALID_URL and h3 turned it
  // into the 500 the deploy run reported. The real exports read the event
  // through h3's own accessors and behave the same on either major.
  g.defineEventHandler = h3Handler;
  g.getMethod = (event: any) => h3GetMethod(event);
  g.getRequestURL = (event: any) => h3GetRequestURL(event);
  g.getHeader = (event: any, name: string) => h3GetHeader(event, name);
  g.setResponseHeader = (event: any, name: string, value: string) => {
    h3SetResponseHeader(event, name, String(value));
  };
  g.getResponseHeader = (event: any, name: string) => h3GetResponseHeader(event, name);
  g.setStatus = (event: any, status: number) => {
    h3SetResponseStatus(event, status);
  };
  g.setResponseStatus = (event: any, status: number) => {
    h3SetResponseStatus(event, status);
  };
  g.sendNoContent = (event: any, code: number) => h3SendNoContent(event, code);
  g.readRawBody = (event: any) => h3ReadRawBody(event, false);
  g.getRequestIP = () => "127.0.0.1";
  g.getCookie = () => undefined;
  g.useEvent = () => ({ headers: new Headers(), path: "/" });
}

installGlobals();

const kv = new MemoryKv();
setKvOverride(kv);

// Loaded after the stubs: the module resolves Nitro auto-imports at call time.
let davMiddleware: any;

// A downstream layer that behaves like the page route + sign-in redirect that
// used to win over the preflight. Returns 302 so a lost short-circuit is
// unmistakable in the status assertion.
let downstreamCalls = 0;
function installHandler() {
  return h3Handler(() => {
    downstreamCalls++;
    return new Response(null, { status: 302, headers: { location: "/auth/signin" } });
  });
}

function client() {
  const app = createApp();
  app.use(davMiddleware);
  app.use(installHandler());
  return toWebHandler(app);
}

function preflight(path: string, headers: Record<string, string> = {}) {
  return new Request(`https://box.test${path}`, {
    method: "OPTIONS",
    headers: {
      origin: ALLOWED_ORIGIN,
      "access-control-request-method": "PUT",
      ...headers,
    },
  });
}

const split = (value: string | null) =>
  (value ?? "").split(",").map((part) => part.trim()).filter(Boolean);

describe("DAV middleware preflight short-circuit", () => {
  const primary = new MemoryDriver("primary");

  before(async () => {
    process.env.NUXT_STORAGE_SECRET = "dav-middleware-storage-secret";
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
    davMiddleware = (await import("../middleware/dav")).default;
  });

  it("loads the middleware as a real handler", () => {
    assert.equal(typeof davMiddleware, "function");
  });

  it("answers an allow-listed preflight with 204 and never reaches the page handler", async () => {
    for (const mount of ["/dav", "/webdav"]) {
      // The reported case: OPTIONS /dav/test.authbackup with Origin + PUT.
      downstreamCalls = 0;
      const res = await client()(preflight(`${mount}/test.authbackup`));
      assert.equal(res.status, 204, `${mount} must not be overwritten by a redirect`);
      assert.equal(res.headers.get("location"), null, `${mount} must not redirect`);
      assert.equal(downstreamCalls, 0, `${mount} must short-circuit before downstream handlers`);
      assert.equal(await res.text(), "", `${mount} preflight body stays empty`);
    }
  });

  it("keeps the full CORS header set on the short-circuited response", async () => {
    const res = await client()(
      preflight("/dav/test.authbackup", {
        "access-control-request-headers": "authorization,content-type,if-none-match",
      })
    );
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
    assert.equal(res.headers.get("access-control-allow-credentials"), null);
    const methods = split(res.headers.get("access-control-allow-methods"));
    for (const method of ["OPTIONS", "GET", "PUT", "PROPFIND", "MOVE"]) {
      assert.ok(methods.includes(method), `allows ${method}`);
    }
    const allowed = split(res.headers.get("access-control-allow-headers"));
    for (const name of ["Authorization", "Content-Type", "If-None-Match"]) {
      assert.ok(allowed.includes(name), `allows header ${name}`);
    }
    assert.equal(res.headers.get("access-control-max-age"), "86400");
    const vary = split(res.headers.get("vary"));
    for (const name of ["Origin", "Access-Control-Request-Method", "Access-Control-Request-Headers"]) {
      assert.ok(vary.includes(name), `varies on ${name}`);
    }
  });

  it("lets a non-allow-listed preflight through without any CORS header", async () => {
    downstreamCalls = 0;
    const res = await client()(
      new Request("https://box.test/dav/test.authbackup", {
        method: "OPTIONS",
        headers: { origin: "https://evil.example", "access-control-request-method": "PUT" },
      })
    );
    // No short-circuit for a foreign origin: the request falls through to
    // handleDav, which answers the plain OPTIONS itself, so the redirect layer
    // behind the middleware never runs and no CORS header is advertised.
    assert.equal(res.status, 200);
    assert.equal(downstreamCalls, 0);
    assert.equal(res.headers.get("dav"), "1");
    assert.equal(res.headers.get("access-control-allow-origin"), null);
    assert.equal(res.headers.get("access-control-allow-methods"), null);
    assert.equal(res.headers.get("access-control-allow-headers"), null);
    assert.equal(res.headers.get("access-control-max-age"), null);
  });

  it("leaves non-DAV paths entirely to the downstream handler", async () => {
    for (const path of ["/auth/signin", "/api/files", "/davx/a.txt"]) {
      downstreamCalls = 0;
      const res = await client()(preflight(path));
      assert.equal(res.status, 302, path);
      assert.equal(downstreamCalls, 1, path);
      assert.equal(res.headers.get("access-control-allow-origin"), null, path);
    }
  });
});
