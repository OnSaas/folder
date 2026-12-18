import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { afterEach, test } from "node:test";
import { OneDriveDriver, type OAuthOptions } from "./onedrive";
import { clearDriverCache, getStoredDriver } from "./index";
import { storageRepository } from "../../repositories/storage";
import { buildProbeDriver, configFromBody, saveStorageFromBody, secretFromBody, toPublicStorage } from "../../utils/storages";
import { decryptSecret, encryptSecret } from "../../utils/storage-secret";
import { MemoryKv } from "../memory";
import { keys } from "../keys";
import { setKvOverride } from "../kv";

const credentials = { clientId: "mock-id", clientSecret: "mock-secret", refreshToken: "mock+/refresh token" };
const online = { ...credentials, useOnlineApi: true };
const isGraph = (req: Request) => new URL(req.url).hostname === "graph.microsoft.com";
const mockFetch = (handle: (req: Request) => Response | Promise<Response>): typeof fetch =>
  async (input, init) => handle(new Request(input, init));
const driverFor = (handle: Parameters<typeof mockFetch>[0], opts: OAuthOptions = online) =>
  new OneDriveDriver("mock", { ...opts }, mockFetch(handle));

dns.lookup = (async () => [{ address: "1.1.1.1", family: 4 }]) as typeof dns.lookup;
syncBuiltinESMExports();
process.env.NUXT_STORAGE_SECRET = "onedrive-local-test-key";
Object.assign(globalThis, {
  createError: ({ status, message }: { status: number; message: string }) =>
    Object.assign(new Error(message), { statusCode: status }),
});

afterEach(() => {
  clearDriverCache();
  setKvOverride(null);
});

test("OpenList GET query contract, concurrent refresh deduplication and access-token cache", async () => {
  let refreshes = 0;
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  let started!: () => void;
  const refreshing = new Promise<void>((resolve) => { started = resolve; });
  const driver = driverFor(async (req) => {
    if (isGraph(req)) {
      assert.equal(req.headers.get("authorization"), "Bearer mock-access");
      return Response.json({ size: 12 });
    }
    refreshes++;
    const url = new URL(req.url);
    assert.equal(url.origin + url.pathname, "https://api.oplist.org/onedrive/renewapi");
    assert.equal(req.method, "GET");
    assert.equal(req.body, null);
    assert.equal(req.headers.get("content-type"), null);
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      refresh_ui: online.refreshToken, server_use: "true", driver_txt: "onedrive_pr",
    });
    started();
    await gate;
    return Response.json({ access_token: "mock-access", expires_in: 300 });
  });
  const requests = Promise.all([driver.head("a"), driver.head("b"), driver.head("c")]);
  await refreshing;
  finish();
  assert.deepEqual((await requests).map((item) => item?.size), [12, 12, 12]);
  await driver.head("d");
  assert.equal(refreshes, 1);
});

for (const renewal of ["rotated", "same", "missing", "callback fails"]) {
  test(`OneDrive refresh-token rotation: ${renewal}`, async () => {
    const calls: string[][] = [];
    const provided = renewal === "missing" ? undefined : renewal === "same" ? online.refreshToken : "mock-rotated";
    const driver = driverFor((req) => isGraph(req)
      ? Response.json({ size: 1 })
      : Response.json({ access_token: "mock-access", refresh_token: provided }), {
      ...online,
      async onRefreshTokenRotated(oldToken, newToken) {
        calls.push([oldToken, newToken]);
        if (renewal === "callback fails") throw new Error("mock write failure");
      },
    });
    assert.equal((await driver.head("a"))?.size, 1);
    assert.equal((await driver.head("b"))?.size, 1);
    assert.deepEqual(calls, provided && provided !== online.refreshToken ? [[online.refreshToken, provided]] : []);
  });
}

for (const success of [true, false]) {
  test(`Graph 401 retries once (${success ? "success" : "another 401"})`, async () => {
    let refreshes = 0;
    const authorizations: (string | null)[] = [];
    const driver = driverFor((req) => {
      if (!isGraph(req)) {
        const url = new URL(req.url);
        assert.equal(url.searchParams.get("refresh_ui"), refreshes === 0 ? online.refreshToken : "mock-refresh-1");
        refreshes++;
        return Response.json({ access_token: `mock-access-${refreshes}`, refresh_token: `mock-refresh-${refreshes}` });
      }
      authorizations.push(req.headers.get("authorization"));
      if (authorizations.length === 1 || !success) return new Response("Unauthorized", { status: 401 });
      return Response.json({ size: 5 });
    });
    if (success) assert.equal((await driver.head("a"))?.size, 5);
    else await assert.rejects(driver.head("a"), { statusCode: 401 });
    assert.equal(refreshes, 2);
    assert.deepEqual(authorizations, ["Bearer mock-access-1", "Bearer mock-access-2"]);
  });
}

test("online renewal maps an internal error inside an HTTP 200 response to 502", async () => {
  const driver = driverFor((req) => {
    assert.equal(isGraph(req), false);
    return Response.json({ text: `Internal server error ${online.refreshToken}` });
  });
  await assert.rejects(driver.head("backup.zip"), {
    statusCode: 502,
    message: "OneDrive token refresh failed (502): Internal server error",
  });
});

test("online mode uploads a 3.7 MB stream to Graph and discards raw 5xx responses", async () => {
  const size = 3_743_456;
  let writes = 0;
  const driver = driverFor(async (req) => {
    if (!isGraph(req)) return Response.json({ access_token: "mock-access" });
    assert.equal(req.method, "PUT");
    assert.equal(req.url, "https://graph.microsoft.com/v1.0/me/drive/root:/Folder/backup.zip:/content");
    assert.equal(req.headers.get("authorization"), "Bearer mock-access");
    assert.equal(req.headers.get("content-type"), "application/zip");
    assert.equal((await req.arrayBuffer()).byteLength, size);
    if (++writes === 1) {
      return new Response("Internal server error, raw response with mock-access", { status: 500 });
    }
    return Response.json({ size });
  });
  const put = () => driver.put("Folder/backup.zip", new Response(new Uint8Array(size)).body!, {
    size, contentType: "application/zip",
  });
  await assert.rejects(put, {
    statusCode: 500,
    message: "OneDrive upload failed (500): Internal server error",
  });
  assert.equal((await put()).size, size);
});

test("Graph 401 does not replay a stream", async () => {
  let refreshes = 0;
  let writes = 0;
  const driver = driverFor((req) => {
    if (!isGraph(req)) {
      refreshes++;
      return Response.json({ access_token: "mock-access" });
    }
    writes++;
    return new Response("Unauthorized", { status: 401 });
  });
  const graph = Reflect.get(driver, "graph").bind(driver);
  const init = { body: new ReadableStream(), duplex: "half" };
  const response = await graph("PUT", "https://graph.microsoft.com/mock", init);
  assert.equal(response.status, 401);
  assert.equal(writes, 1);
  assert.equal(refreshes, 1);
});

test("refresh failures redact credentials in upstream fields and discard transport errors", async () => {
  const exposed = ["mock-access", "mock-rotated", online.refreshToken, encodeURIComponent(online.refreshToken)];
  for (const handle of [
    () => Response.json({
      text: `Invalid credentials: ${exposed.join(" ")}`,
      access_token: exposed[0],
      refresh_token: exposed[1],
    }, { status: 400 }),
    (req: Request) => { throw new Error(req.url); },
  ]) {
    await assert.rejects(driverFor(handle).head("a"), (error: Error) => {
      for (const token of exposed) assert.ok(!error.message.includes(token));
      return true;
    });
  }
});

test("self-managed OAuth keeps the Microsoft POST form and rotates refresh tokens", async () => {
  const calls: string[][] = [];
  const driver = driverFor(async (req) => {
    if (isGraph(req)) return Response.json({ size: 7 });
    assert.equal(req.url, "https://login.microsoftonline.com/common/oauth2/v2.0/token");
    assert.equal(req.method, "POST");
    assert.equal(req.headers.get("content-type"), "application/x-www-form-urlencoded");
    assert.deepEqual(Object.fromEntries(new URLSearchParams(await req.text())), {
      client_id: credentials.clientId, client_secret: credentials.clientSecret, refresh_token: credentials.refreshToken,
      grant_type: "refresh_token", scope: "offline_access files.readwrite.all",
    });
    return Response.json({ access_token: "mock-access", refresh_token: "mock-rotated" });
  }, { ...credentials, async onRefreshTokenRotated(...args) { calls.push(args); } });
  assert.equal((await driver.head("a"))?.size, 7);
  assert.deepEqual(calls, [[credentials.refreshToken, "mock-rotated"]]);
});

test("OneDrive probes require mode-specific credentials and return rotations even after a Graph test failure", async () => {
  const body = { type: "onedrive", useOnlineApi: true, refreshToken: online.refreshToken };
  await assert.rejects(buildProbeDriver({ ...body, refreshToken: "" }), { statusCode: 400 });
  await assert.rejects(buildProbeDriver({ ...body, useOnlineApi: false }), { statusCode: 400 });
  const driver = await buildProbeDriver(body, mockFetch((req) => isGraph(req)
    ? new Response("Forbidden", { status: 403 })
    : Response.json({ access_token: "mock-access", refresh_token: "mock-rotated" })));
  assert.ok(driver instanceof OneDriveDriver);
  const result = await driver.testWithRefreshToken();
  assert.equal(result.ok, false);
  assert.equal(result.refreshToken, "mock-rotated");
});

test("OneDrive storage parses modes, validates switches, preserves existing blanks and exposes only public config", async () => {
  setKvOverride(new MemoryKv());
  const body = { type: "onedrive", mountPath: "/One/", ...credentials };
  assert.deepEqual(secretFromBody("onedrive", body), credentials);
  assert.deepEqual(secretFromBody("onedrive", { ...body, useOnlineApi: true }), { refreshToken: body.refreshToken });
  await assert.rejects(saveStorageFromBody({ ...body, clientId: "" }), { statusCode: 400 });
  await assert.rejects(saveStorageFromBody({ ...body, useOnlineApi: true, refreshToken: "" }), { statusCode: 400 });
  const direct = await saveStorageFromBody(body);
  assert.equal(direct.mountPath, "one");
  const onlineRecord = await saveStorageFromBody({ useOnlineApi: true }, direct);
  assert.deepEqual(JSON.parse(await decryptSecret(onlineRecord.secret!)), { refreshToken: body.refreshToken });
  assert.deepEqual(configFromBody("onedrive", {}, onlineRecord), { useOnlineApi: true, rootPrefix: "" });
  assert.equal(configFromBody("onedrive", { useOnlineApi: false }, onlineRecord).useOnlineApi, false);
  assert.deepEqual(toPublicStorage(onlineRecord).config, { useOnlineApi: true, rootPrefix: "" });
  assert.doesNotMatch(JSON.stringify(toPublicStorage(onlineRecord)), /mock-|v1\./);
  assert.equal((await saveStorageFromBody({ name: "Edited" }, onlineRecord)).secret, onlineRecord.secret);
  await assert.rejects(saveStorageFromBody({ useOnlineApi: false }, onlineRecord), { statusCode: 400 });
  await assert.rejects(saveStorageFromBody({ useOnlineApi: false, ...credentials, clientSecret: "" }, onlineRecord), { statusCode: 400 });
  const switched = await saveStorageFromBody({ useOnlineApi: false, ...credentials }, onlineRecord);
  assert.deepEqual(JSON.parse(await decryptSecret(switched.secret!)), credentials);
  await assert.rejects(
    saveStorageFromBody({ type: "onedrive", mountPath: "/Primary/", ...credentials }),
    { statusCode: 400, message: "Mount path primary is reserved" },
  );
});

for (const persisted of [credentials.refreshToken, "mock-rotated", "mock-newer"]) {
  test(`stored driver writes only when the encrypted token still matches (${persisted === credentials.refreshToken ? "matches" : persisted})`, async (t) => {
    const kv = new MemoryKv();
    setKvOverride(kv);
    const set = t.mock.method(kv, "set");
    t.mock.method(globalThis, "fetch", mockFetch((req) => isGraph(req)
      ? Response.json({ size: 8 })
      : Response.json({ access_token: "mock-access", refresh_token: "mock-rotated" })));
    const rec = await saveStorageFromBody({ type: "onedrive", mountPath: "one", ...online });
    const [driver, concurrent] = await Promise.all([getStoredDriver(rec.id), getStoredDriver(rec.id)]);
    assert.equal(driver, concurrent);
    await storageRepository.updateSecret(rec.id, rec.secret!, await encryptSecret(JSON.stringify({ refreshToken: persisted })));
    set.mock.resetCalls();
    await driver.head("a");
    const writes = set.mock.calls.map((call) => call.arguments[0]);
    assert.deepEqual(writes, persisted === credentials.refreshToken ? [keys.storage(rec.id)] : []);
    const stored = await storageRepository.get(rec.id);
    assert.deepEqual(JSON.parse(await decryptSecret(stored!.secret!)), {
      refreshToken: persisted === credentials.refreshToken ? "mock-rotated" : persisted,
    });
    assert.equal(await getStoredDriver(rec.id), driver);
  });
}

test("pages through a mounted OneDrive directory using Graph's continuation token", async () => {
  const calls: string[] = [];
  const driver = driverFor(req => {
    if (!isGraph(req)) return Response.json({ access_token: "mock-access", expires_in: 300 });
    const url = new URL(req.url);
    assert.match(url.pathname, /\/root:\/mounted:\/children$/);
    const page = url.searchParams.get("$skiptoken");
    calls.push(page ?? "first");
    return Response.json(page
      ? { value: [{ name: "b", size: 1 }] }
      : { value: [{ name: "a", size: 1 }], "@odata.nextLink": `${url.origin}${url.pathname}?%24skiptoken=page2` });
  }, { ...online, rootPrefix: "mounted" });
  const first = await driver.listDirectory("", { limit: 1 });
  assert.deepEqual(first.items.map(item => item.path), ["a"]);
  assert.equal(first.cursor, "page2");
  assert.deepEqual((await driver.listDirectory("", { limit: 1, cursor: first.cursor })).items.map(item => item.path), ["b"]);
  assert.deepEqual(calls, ["first", "page2"]);
});

for (const [rootPrefix, path, endpoint] of [
  ["mounted", "new", "/root:/mounted:/children"],
  ["", "new", "/root/children"],
  ["mounted", "nested/new", "/root:/mounted/nested:/children"],
]) {
  test(`OneDrive mkdir targets ${endpoint}`, async () => {
    const driver = driverFor(async (req) => {
      if (!isGraph(req)) return Response.json({ access_token: "mock-access" });
      assert.equal(req.method, "POST");
      assert.ok(new URL(req.url).pathname.endsWith(endpoint));
      assert.equal((await req.json()).name, "new");
      return Response.json({ folder: {} }, { status: 201 });
    }, { ...online, rootPrefix });
    await driver.mkdir(path);
  });
}

for (const isFolder of [true, false]) {
  test(`OneDrive mkdir checks the conflicting ${isFolder ? "folder" : "file"}`, async () => {
    const calls: string[] = [];
    const driver = driverFor((req) => {
      if (!isGraph(req)) return Response.json({ access_token: "mock-access" });
      calls.push(req.method);
      if (req.method === "POST") return Response.json({}, { status: 409 });
      assert.match(req.url, /\/root:\/mounted\/new$/);
      return Response.json(isFolder ? { folder: {} } : { file: {} });
    }, { ...online, rootPrefix: "mounted" });
    if (isFolder) await driver.mkdir("new");
    else await assert.rejects(driver.mkdir("new"), { statusCode: 409 });
    assert.deepEqual(calls, ["POST", "GET"]);
  });
}

for (const fail of [false, true]) {
  test(`OneDrive large copy ${fail ? "cancels its failed session" : "uses bounded upload fragments"}`, async () => {
    const blockSize = 320 * 1024;
    const size = 17 * blockSize;
    let produced = 0;
    let uploaded = 0;
    let cancelled = false;
    let deleted = false;
    let probes = 0;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (produced === size) return controller.close();
        produced += blockSize;
        controller.enqueue(new Uint8Array(blockSize));
      },
      cancel() { cancelled = true; },
    });
    const driver = driverFor(async (req) => {
      const url = new URL(req.url);
      if (url.hostname === "api.oplist.org") return Response.json({ access_token: "mock-access" });
      if (req.method === "GET" && url.pathname.endsWith(":/content")) return new Response(source);
      if (req.method === "GET" && isGraph(req)) return Response.json({ size });
      if (req.method === "GET") {
        probes++;
        assert.equal(req.headers.get("authorization"), null);
        return Response.json({ nextExpectedRanges: [`${uploaded}-`] });
      }
      if (req.method === "POST") {
        assert.match(url.pathname, /\/root:\/target:\/createUploadSession$/);
        return Response.json({ uploadUrl: "https://1.1.1.1/session" });
      }
      assert.equal(req.headers.get("authorization"), null);
      if (req.method === "DELETE") {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      const length = (await req.arrayBuffer()).byteLength;
      assert.equal(length, Math.min(10 * blockSize, size - uploaded));
      assert.equal(req.headers.get("content-range"), `bytes ${uploaded}-${uploaded + length - 1}/${size}`);
      uploaded += length;
      if (fail) return Response.json({}, { status: 403 });
      if (uploaded === size) return Response.json({ size }, { status: 201 });
      assert.ok(produced < size);
      return new Response(null, { status: 503 });
    });
    if (fail) {
      await assert.rejects(driver.copy("source", "target"), { statusCode: 403 });
      assert.equal(cancelled, true);
      assert.equal(deleted, true);
    } else {
      await driver.copy("source", "target");
      assert.equal(uploaded, size);
      assert.equal(deleted, false);
      assert.equal(probes, 1);
    }
  });
}
