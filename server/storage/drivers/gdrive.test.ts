import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { afterEach, test } from "node:test";
import { GDriveDriver, type GDriveOptions } from "./gdrive";
import { clearDriverCache, getStoredDriver } from "./index";
import { storageRepository } from "../../repositories/storage";
import { buildProbeDriver, configFromBody, saveStorageFromBody, secretFromBody, toPublicStorage } from "../../utils/storages";
import { decryptSecret, encryptSecret } from "../../utils/storage-secret";
import { MemoryKv } from "../memory";
import { keys } from "../keys";
import { setKvOverride } from "../kv";

const credentials = { clientId: "mock-id", clientSecret: "mock-secret", refreshToken: "mock+/refresh token" };
const online = { ...credentials, useOnlineApi: true };
const isDrive = (req: Request) => new URL(req.url).hostname === "www.googleapis.com";
const driveFile = (size: number) => Response.json({ files: [{ id: "mock-file", size: String(size) }] });
const mockFetch = (handle: (req: Request) => Response | Promise<Response>): typeof fetch =>
  async (input, init) => handle(new Request(input, init));
const driverFor = (handle: Parameters<typeof mockFetch>[0], opts: GDriveOptions = online) =>
  new GDriveDriver("mock", { ...opts }, mockFetch(handle));

dns.lookup = (async () => [{ address: "1.1.1.1", family: 4 }]) as typeof dns.lookup;
syncBuiltinESMExports();
process.env.NUXT_STORAGE_SECRET = "gdrive-local-test-key";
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
    if (isDrive(req)) {
      assert.equal(req.headers.get("authorization"), "Bearer mock-access");
      return driveFile(12);
    }
    refreshes++;
    const url = new URL(req.url);
    assert.equal(url.origin + url.pathname, "https://api.oplist.org/googleui/renewapi");
    assert.equal(req.method, "GET");
    assert.equal(req.body, null);
    assert.equal(req.headers.get("content-type"), null);
    assert.equal(req.headers.get("authorization"), null);
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      refresh_ui: online.refreshToken, server_use: "true", driver_txt: "googleui_go",
    });
    started();
    await gate;
    return Response.json({ access_token: "mock-access", refresh_token: online.refreshToken, expires_in: 300 });
  });
  const requests = Promise.all([driver.head("a"), driver.head("b"), driver.head("c")]);
  await refreshing;
  finish();
  assert.deepEqual((await requests).map((item) => item?.size), [12, 12, 12]);
  await driver.head("d");
  assert.equal(refreshes, 1);
});

for (const renewal of ["rotated", "same", "callback fails"]) {
  test(`Google Drive refresh-token rotation: ${renewal}`, async () => {
    const calls: string[][] = [];
    const provided = renewal === "same" ? online.refreshToken : "mock-rotated";
    const driver = driverFor((req) => isDrive(req)
      ? driveFile(1)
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
  test(`Drive API 401 retries once (${success ? "success" : "another 401"})`, async () => {
    let refreshes = 0;
    const authorizations: (string | null)[] = [];
    const driver = driverFor((req) => {
      if (!isDrive(req)) {
        const url = new URL(req.url);
        assert.equal(url.searchParams.get("refresh_ui"), refreshes === 0 ? online.refreshToken : "mock-refresh-1");
        refreshes++;
        return Response.json({ access_token: `mock-access-${refreshes}`, refresh_token: `mock-refresh-${refreshes}` });
      }
      authorizations.push(req.headers.get("authorization"));
      if (authorizations.length === 1 || !success) return new Response("Unauthorized", { status: 401 });
      return driveFile(5);
    });
    if (success) assert.equal((await driver.head("a"))?.size, 5);
    else await assert.rejects(driver.head("a"), { statusCode: 401 });
    assert.equal(refreshes, 2);
    assert.deepEqual(authorizations, ["Bearer mock-access-1", "Bearer mock-access-2"]);
  });
}

test("Drive API 401 does not replay a stream", async () => {
  let refreshes = 0;
  let writes = 0;
  const driver = driverFor((req) => {
    if (!isDrive(req)) {
      refreshes++;
      return Response.json({ access_token: "mock-access", refresh_token: online.refreshToken });
    }
    writes++;
    return new Response("Unauthorized", { status: 401 });
  });
  const api = Reflect.get(driver, "api").bind(driver);
  const init = { body: new ReadableStream(), duplex: "half" };
  const response = await api("PUT", "https://www.googleapis.com/mock", init);
  assert.equal(response.status, 401);
  assert.equal(writes, 1);
  assert.equal(refreshes, 1);
});

test("refresh failures discard upstream fields and transport errors", async () => {
  const exposed = ["mock-access", "mock-rotated", online.refreshToken, encodeURIComponent(online.refreshToken)];
  for (const handle of [
    () => Response.json({
      text: `Invalid credentials: ${exposed.join(" ")}`,
      access_token: exposed[0],
      refresh_token: exposed[1],
    }, { status: 400 }),
    () => Response.json({ access_token: exposed[0], text: exposed.join(" ") }),
    (req: Request) => { throw new Error(req.url); },
  ]) {
    await assert.rejects(driverFor(handle).head("a"), (error: Error) => {
      for (const token of exposed) assert.ok(!error.message.includes(token));
      return true;
    });
  }
});

test("malformed Drive responses do not expose the upstream body", async () => {
  const driver = driverFor((req) => isDrive(req)
    ? new Response("mock-sensitive-upstream-body")
    : Response.json({ access_token: "mock-access", refresh_token: online.refreshToken }));
  await assert.rejects(driver.head("a"), { message: "Invalid Google Drive response", statusCode: 502 });
});

test("self-managed OAuth keeps the Google POST form and accepts an access-token-only response", async () => {
  const driver = driverFor(async (req) => {
    if (isDrive(req)) return driveFile(7);
    assert.equal(req.url, "https://oauth2.googleapis.com/token");
    assert.equal(req.method, "POST");
    assert.equal(req.headers.get("content-type"), "application/x-www-form-urlencoded");
    assert.deepEqual(Object.fromEntries(new URLSearchParams(await req.text())), {
      client_id: credentials.clientId, client_secret: credentials.clientSecret, refresh_token: credentials.refreshToken,
      grant_type: "refresh_token",
    });
    return Response.json({ access_token: "mock-access" });
  }, credentials);
  assert.equal((await driver.head("a"))?.size, 7);
});

test("Google Drive probes require mode-specific credentials and return rotations even after a Drive API test failure", async () => {
  const body = { type: "gdrive", useOnlineApi: true, refreshToken: online.refreshToken, rootFolderId: "mock-root" };
  await assert.rejects(buildProbeDriver({ ...body, refreshToken: "" }), { statusCode: 400 });
  await assert.rejects(buildProbeDriver({ ...body, useOnlineApi: false }), { statusCode: 400 });
  const driver = await buildProbeDriver(body, mockFetch((req) => {
    if (isDrive(req)) {
      assert.match(new URL(req.url).searchParams.get("q") || "", /mock-root/);
      return new Response("mock-sensitive-upstream-body", { status: 403 });
    }
    return Response.json({ access_token: "mock-access", refresh_token: "mock-rotated" });
  }));
  assert.ok(driver instanceof GDriveDriver);
  const result = await driver.testWithRefreshToken();
  assert.deepEqual(result, { ok: false, message: "permission", refreshToken: "mock-rotated" });
});

test("storage sidebar visibility defaults on, persists, validates and keeps credentials across light updates", async () => {
  setKvOverride(new MemoryKv());
  const body = { type: "gdrive", mountPath: "sidebar", ...credentials };
  const created = await saveStorageFromBody(body);
  assert.equal(created.showInSidebar, true);
  assert.equal(toPublicStorage(created).showInSidebar, true);

  const hidden = await saveStorageFromBody({ showInSidebar: false }, created);
  assert.equal(hidden.showInSidebar, false);
  assert.equal(hidden.secret, created.secret);
  assert.equal(toPublicStorage(hidden).showInSidebar, false);
  assert.equal((await storageRepository.get(created.id))?.showInSidebar, false);

  const shown = await saveStorageFromBody({ showInSidebar: true }, hidden);
  assert.equal(shown.showInSidebar, true);
  assert.equal(shown.secret, created.secret);
  assert.equal(toPublicStorage(shown).showInSidebar, true);
  assert.equal((await storageRepository.get(created.id))?.showInSidebar, true);

  for (const invalid of ["no", 0, null]) {
    await assert.rejects(
      saveStorageFromBody({ showInSidebar: invalid }, shown),
      { statusCode: 400, message: "showInSidebar must be a boolean" },
    );
  }
});

test("Google Drive storage parses modes, validates switches, preserves existing blanks and exposes only public config", async () => {
  setKvOverride(new MemoryKv());
  const body = { type: "gdrive", mountPath: "/One/", ...credentials };
  assert.deepEqual(secretFromBody("gdrive", body), credentials);
  assert.deepEqual(secretFromBody("gdrive", { ...body, useOnlineApi: true }), { refreshToken: body.refreshToken });
  await assert.rejects(saveStorageFromBody({ ...body, clientId: "" }), { statusCode: 400 });
  await assert.rejects(saveStorageFromBody({ ...body, useOnlineApi: true, refreshToken: "" }), { statusCode: 400 });
  const direct = await saveStorageFromBody(body);
  assert.equal(direct.mountPath, "one");
  const onlineRecord = await saveStorageFromBody({ useOnlineApi: true }, direct);
  assert.deepEqual(JSON.parse(await decryptSecret(onlineRecord.secret!)), { refreshToken: body.refreshToken });
  assert.deepEqual(configFromBody("gdrive", {}, onlineRecord), { useOnlineApi: true, rootPrefix: "", rootFolderId: "" });
  assert.equal(configFromBody("gdrive", { useOnlineApi: false }, onlineRecord).useOnlineApi, false);
  assert.deepEqual(toPublicStorage(onlineRecord).config, { useOnlineApi: true, rootPrefix: "", rootFolderId: "" });
  assert.doesNotMatch(JSON.stringify(toPublicStorage(onlineRecord)), /mock-|v1\./);
  assert.equal((await saveStorageFromBody({ name: "Edited" }, onlineRecord)).secret, onlineRecord.secret);
  await assert.rejects(saveStorageFromBody({ useOnlineApi: false }, onlineRecord), { statusCode: 400 });
  await assert.rejects(saveStorageFromBody({ useOnlineApi: false, ...credentials, clientSecret: "" }, onlineRecord), { statusCode: 400 });
  const switched = await saveStorageFromBody({ useOnlineApi: false, ...credentials }, onlineRecord);
  assert.deepEqual(JSON.parse(await decryptSecret(switched.secret!)), credentials);
  await assert.rejects(
    saveStorageFromBody({ type: "gdrive", mountPath: "/Primary/", ...credentials }),
    { statusCode: 400, message: "Mount path primary is reserved" },
  );
});

for (const persisted of [credentials.refreshToken, "mock-rotated", "mock-newer"]) {
  test(`stored driver writes only when the encrypted token still matches (${persisted === credentials.refreshToken ? "matches" : persisted})`, async (t) => {
    const kv = new MemoryKv();
    setKvOverride(kv);
    const set = t.mock.method(kv, "set");
    t.mock.method(globalThis, "fetch", mockFetch((req) => isDrive(req)
      ? driveFile(8)
      : Response.json({ access_token: "mock-access", refresh_token: "mock-rotated" })));
    const rec = await saveStorageFromBody({ type: "gdrive", mountPath: "one", ...online });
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

test("uses the mounted folder for empty prefixes and exposes Drive page tokens", async () => {
  const calls: string[] = [];
  const driver = driverFor(req => {
    if (!isDrive(req)) return Response.json({ access_token: "mock-access", refresh_token: online.refreshToken, expires_in: 300 });
    const url = new URL(req.url);
    const query = url.searchParams.get("q") || "";
    if (query.includes("name = 'mounted'")) {
      return Response.json({ files: [{ id: "mount-id", mimeType: "application/vnd.google-apps.folder" }] });
    }
    assert.match(query, /^'mount-id' in parents/);
    const page = url.searchParams.get("pageToken");
    calls.push(page ?? "first");
    return Response.json(page
      ? { files: [{ id: "b", name: "b", size: "1" }] }
      : { files: [{ id: "a", name: "a", size: "1" }], nextPageToken: "page2" });
  }, { ...online, rootPrefix: "mounted" });
  assert.equal((await driver.list("")).items[0]?.path, "a");
  const first = await driver.listDirectory("", { limit: 1 });
  assert.equal(first.cursor, "page2");
  assert.equal((await driver.listDirectory("", { limit: 1, cursor: first.cursor })).items[0]?.path, "b");
  assert.deepEqual(calls, ["first", "first", "page2"]);
});

test("Google Drive large copy resumes from the acknowledged byte and bounds chunk sizes", async () => {
  const blockSize = 256 * 1024;
  const size = 25 * blockSize;
  let produced = 0;
  let next = 0;
  const sent: number[] = [];
  const driver = driverFor(async (req) => {
    if (!isDrive(req)) return Response.json({ access_token: "mock-access", refresh_token: online.refreshToken });
    const url = new URL(req.url);
    if (url.searchParams.get("alt") === "media") {
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          if (produced === size) return controller.close();
          produced += blockSize;
          controller.enqueue(new Uint8Array(blockSize));
        },
      }));
    }
    if (url.searchParams.get("uploadType") === "resumable") {
      assert.equal(req.method, "PATCH");
      assert.equal(req.headers.get("x-upload-content-length"), String(size));
      return new Response(null, { headers: { location: "https://www.googleapis.com/upload/session" } });
    }
    if (url.pathname !== "/upload/session") return driveFile(size);
    const length = (await req.arrayBuffer()).byteLength;
    assert.equal(req.headers.get("content-range"), `bytes ${next}-${next + length - 1}/${size}`);
    sent.push(length);
    if (sent.length === 1) {
      assert.ok(produced < size);
      next = blockSize;
    } else {
      next += length;
    }
    if (next === size) return Response.json({ id: "mock-file" });
    return new Response(null, { status: 308, headers: { range: `bytes=0-${next - 1}` } });
  });
  await driver.copy("source", "target");
  assert.deepEqual(sent, [16 * blockSize, 15 * blockSize, 9 * blockSize]);
});
