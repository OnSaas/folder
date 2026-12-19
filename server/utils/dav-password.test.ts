import { describe, it, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { MemoryKv } from "../storage/memory";
import { delKey, getJson, setJson, setKvOverride } from "../storage/kv";
import { keys } from "../storage/keys";
import { userRepository } from "../repositories/user";
import { bucketRepository } from "../repositories/bucket";
import { hashPassword, sha256Hex } from "./password";
import { decryptSecret } from "./storage-secret";
import { cleanPath, getFileType } from "../../shared/utils/helper";
import {
  allowedExtensions,
  fileTypes,
  fileIcons,
  validTextFiles,
} from "../../shared/utils/constants";
import { handleDav } from "./webdav";

function installGlobals() {
  const g = globalThis as any;
  g.cleanPath = cleanPath;
  g.getFileType = getFileType;
  g.allowedExtensions = allowedExtensions;
  g.fileTypes = fileTypes;
  g.fileIcons = fileIcons;
  g.validTextFiles = validTextFiles;
  g.defineEventHandler = (fn: any) => fn;
  g.createError = (opts: any) => {
    const err: any = new Error(opts?.message || "error");
    err.statusCode = opts?.status;
    err.status = opts?.status;
    return err;
  };
  g.getMethod = (event: any) => event.method;
  g.getRouterParam = (event: any, name: string) => event.params?.[name];
  g.readBody = async (event: any) => event._body;
  g.getRequestURL = (event: any) => new URL(`https://dav.test${event.path || "/"}`);
  g.getHeader = (event: any, name: string) =>
    event.headers?.get?.(name) ?? event.headers?.get?.(name.toLowerCase()) ?? undefined;
  g.setResponseHeader = (event: any, name: string, value: string) => {
    event.resHeaders[name] = String(value);
  };
  g.setResponseStatus = (event: any, status: number) => {
    event.status = status;
  };
  g.readRawBody = async (event: any) => event.body ?? undefined;
  g.getRequestIP = () => "127.0.0.1";
  g.getCookie = () => undefined;
  g.requireUserSession = async (event: any) => {
    if (!event._session) {
      const err: any = new Error("unauthorized");
      err.statusCode = 401;
      throw err;
    }
    return event._session;
  };
}

installGlobals();

const kv = new MemoryKv();
setKvOverride(kv);

const getDav = (await import("~~/server/api/user/dav.get")).default;
const patchDav = (await import("~~/server/api/user/dav.patch")).default;
const postPassword = (await import("~~/server/api/user/dav-password.post")).default;
const patchPassword = (await import("~~/server/api/user/dav-password/[id]")).default;

const session = { user: { id: "owner", name: "Owner" } };
let ip = "203.0.113.10";
let ipN = 10;

function apiEvent(method: string, body?: unknown, params?: Record<string, string>, authed = true) {
  return {
    method,
    path: "/api/user/dav",
    _body: body,
    params,
    headers: new Headers(),
    resHeaders: {} as Record<string, string>,
    _session: authed ? session : undefined,
  };
}

async function call(handler: (event: any) => Promise<any>, event: ReturnType<typeof apiEvent>) {
  try {
    return { status: 200, body: await handler(event) };
  } catch (err: any) {
    return { status: err.statusCode ?? err.status ?? 500, body: undefined as any, error: err };
  }
}

function davEvent(credentials: string) {
  const headers = new Headers();
  headers.set("authorization", "Basic " + Buffer.from(credentials).toString("base64"));
  headers.set("cf-connecting-ip", ip);
  return {
    method: "PROPFIND",
    path: "/dav/",
    headers,
    status: 200,
    resHeaders: {} as Record<string, string>,
  };
}

async function dav(credentials: string) {
  const background: Promise<void>[] = [];
  const event = {
    ...davEvent(credentials),
    context: { waitUntil: (task: Promise<void>) => background.push(task) },
  };
  try {
    const body = await handleDav(event);
    await Promise.all(background);
    return { status: event.status, body };
  } catch (err: any) {
    return { status: err.statusCode ?? err.status ?? 500, body: undefined as unknown };
  }
}

const text = (body: unknown) => body instanceof Uint8Array
  ? new TextDecoder().decode(body)
  : String(body ?? "");

describe("WebDAV passwords", () => {
  before(async () => {
    process.env.NUXT_STORAGE_SECRET = "dav-password-test-secret";
    delete process.env.NUXT_SESSION_PASSWORD;
    process.env.NUXT_BUCKET_NAME = "files";
    await setJson(keys.owner(), "owner");
    await userRepository.create({ id: "owner", name: "Owner", createdAt: 1 });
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

  beforeEach(async () => {
    ip = `203.0.113.${++ipN}`;
    await userRepository.changeDavCredentials("owner", () => []);
    const current = await userRepository.getProfile("owner");
    assert.ok(current);
    await userRepository.update({
      ...current,
      name: "Owner",
      davUsername: "ada",
    });
    await delKey(keys.davDisplayName());
    delete process.env.NUXT_ADMIN_PASSWORD_HASH;
  });

  it("saves short custom passwords, authenticates them, and drops the previous value", async () => {
    const created = await call(postPassword, apiEvent("POST", { note: "短", password: "a" }));
    assert.equal(created.status, 200);
    assert.equal(created.body.password, "a");
    assert.equal(created.body.settings.credentials[0].password, "a");
    assert.equal(created.body.settings.credentials[0].viewable, true);
    const id = created.body.settings.credentials[0].id as string;

    const stored = await userRepository.get("owner");
    const packed = stored?.davCredentials?.[0]?.encryptedPassword ?? "";
    assert.match(packed, /^v2\.[a-f0-9]{32}\./);
    assert.notEqual(packed, "a");
    assert.equal(JSON.stringify(stored).includes('"a"'), false);
    assert.equal(await decryptSecret(packed), "a");
    assert.equal((await dav("someone:a")).status, 207);
    assert.equal((await dav("someone:b")).status, 401);

    const changed = await call(patchPassword, apiEvent("PATCH", { password: "123" }, { id }));
    assert.equal(changed.status, 200);
    assert.equal(changed.body.credentials[0].password, "123");
    const storedNext = await userRepository.get("owner");
    assert.equal(JSON.stringify(storedNext).includes('"123"'), false);
    assert.match(storedNext?.davCredentials?.[0]?.encryptedPassword ?? "", /^v2\.[a-f0-9]{32}\./);
    assert.equal(storedNext?.davCredentials?.[0]?.hash, undefined);
    assert.equal((await dav("other:a")).status, 401);
    assert.equal((await dav("other:123")).status, 207);
  });

  it("returns plaintext from the signed-in settings API and hides it everywhere else", async () => {
    const password = "folder-plain-8f3c1a9b";
    const created = await call(postPassword, apiEvent("POST", { note: "查看", password }));
    assert.equal(created.status, 200);
    const viewed = await call(getDav, apiEvent("GET"));
    assert.equal(viewed.status, 200);
    assert.equal(viewed.body.credentials[0].password, password);
    assert.equal(viewed.body.credentials[0].viewable, true);

    assert.equal((await call(getDav, apiEvent("GET", undefined, undefined, false))).status, 401);
    assert.equal((await call(postPassword, apiEvent("POST", { note: "x", password: "z" }, undefined, false))).status, 401);
    assert.equal((await call(patchDav, apiEvent("PATCH", { username: "nope" }, undefined, false))).status, 401);

    const prop = await dav(`any:${password}`);
    assert.equal(prop.status, 207);
    assert.equal(text(prop.body).includes(password), false);
    assert.equal(JSON.stringify(await userRepository.get("owner")).includes(password), false);
  });

  it("updates a note without changing the stored password", async () => {
    const created = await call(postPassword, apiEvent("POST", { note: "旧备注", password: "keep-me" }));
    const id = created.body.settings.credentials[0].id as string;
    const before = (await userRepository.get("owner"))?.davCredentials?.[0]?.encryptedPassword;
    const updated = await call(patchPassword, apiEvent("PATCH", { note: "新备注" }, { id }));
    assert.equal(updated.status, 200);
    assert.equal(updated.body.credentials[0].note, "新备注");
    assert.equal(updated.body.credentials[0].password, "keep-me");
    assert.equal((await userRepository.get("owner"))?.davCredentials?.[0]?.encryptedPassword, before);
    assert.equal((await dav("u:keep-me")).status, 207);
  });

  it("hides a legacy hash until the password is replaced, then stores ciphertext", async () => {
    const user = await userRepository.get("owner");
    assert.ok(user);
    await setJson(keys.user("owner"), {
      ...user,
      davCredentials: [{
        id: "legacy",
        note: "旧",
        createdAt: 1,
        enabled: true,
        hash: await sha256Hex("legacy-secret"),
      }],
    });
    const viewed = await call(getDav, apiEvent("GET"));
    assert.equal(viewed.body.credentials[0].password, null);
    assert.equal(viewed.body.credentials[0].legacy, true);
    assert.equal(viewed.body.credentials[0].viewable, false);
    assert.equal(JSON.stringify(viewed.body).includes("legacy-secret"), false);
    assert.equal((await dav("ignored:legacy-secret")).status, 207);
    assert.equal((await dav("ignored:nope")).status, 401);

    const updated = await call(patchPassword, apiEvent("PATCH", { password: "a" }, { id: "legacy" }));
    assert.equal(updated.body.credentials[0].password, "a");
    assert.equal(updated.body.credentials[0].legacy, false);
    assert.equal(updated.body.credentials[0].viewable, true);
    const stored = await userRepository.get("owner");
    assert.equal(stored?.davCredentials?.[0]?.hash, undefined);
    assert.match(stored?.davCredentials?.[0]?.encryptedPassword ?? "", /^v2\.[a-f0-9]{32}\./);
    assert.equal(JSON.stringify(stored).includes('"a"'), false);
    assert.equal(JSON.stringify(stored).includes("legacy-secret"), false);
    assert.equal((await dav("x:legacy-secret")).status, 401);
    assert.equal((await dav("x:a")).status, 207);
  });

  it("still accepts a legacy PBKDF2 hash and rejects it when disabled", async () => {
    const user = await userRepository.get("owner");
    assert.ok(user);
    await setJson(keys.user("owner"), {
      ...user,
      davCredentials: [{
        id: "slow",
        note: "慢",
        createdAt: 1,
        enabled: true,
        hash: await hashPassword("pbkdf-secret"),
      }],
    });
    const viewed = await call(getDav, apiEvent("GET"));
    assert.equal(viewed.body.credentials[0].password, null);
    assert.equal(viewed.body.credentials[0].legacy, true);
    assert.equal((await dav("whoever:pbkdf-secret")).status, 207);
    await call(patchPassword, apiEvent("PATCH", { enabled: false }, { id: "slow" }));
    assert.equal((await dav("whoever:pbkdf-secret")).status, 401);
  });

  it("returns a generated password in plaintext and rejects it after disable", async () => {
    const created = await call(postPassword, apiEvent("POST", { note: "电脑", generate: true }));
    assert.equal(created.status, 200);
    const password = created.body.password as string;
    assert.ok(password.length >= 16);
    assert.equal(created.body.settings.credentials[0].password, password);
    const viewed = await call(getDav, apiEvent("GET"));
    assert.equal(viewed.body.credentials[0].password, password);
    assert.equal(JSON.stringify(await userRepository.get("owner")).includes(password), false);
    assert.equal((await dav(`client:${password}`)).status, 207);

    const id = created.body.settings.credentials[0].id as string;
    const disabled = await call(patchPassword, apiEvent("PATCH", { enabled: false }, { id }));
    assert.equal(disabled.body.credentials[0].password, password);
    assert.equal(disabled.body.credentials[0].enabled, false);
    assert.equal((await dav(`client:${password}`)).status, 401);
    await call(patchPassword, apiEvent("PATCH", { enabled: true }, { id }));
    assert.equal((await dav(`client:${password}`)).status, 207);

    const regenerated = await call(patchPassword, apiEvent("PATCH", { generate: true }, { id }));
    const next = regenerated.body.credentials[0].password as string;
    assert.ok(next && next !== password);
    assert.equal(JSON.stringify(await userRepository.get("owner")).includes(next), false);
    assert.equal((await dav(`client:${next}`)).status, 207);
    assert.equal((await dav(`client:${password}`)).status, 401);
  });

  it("authenticates and changes independent DAV passwords without listing KV", async (t) => {
    const listing = t.mock.method(kv, "keys");
    const first = await call(postPassword, apiEvent("POST", { note: "First", password: "first-pass" }));
    assert.equal(first.status, 200);
    const { id } = first.body.settings.credentials[0];
    assert.equal((await dav("client:first-pass")).status, 207);
    const second = await call(postPassword, apiEvent("POST", { note: "Second", password: "second-pass" }));
    assert.equal(second.status, 200);
    assert.equal((await dav("client:first-pass")).status, 207);
    assert.equal((await dav("client:second-pass")).status, 207);
    assert.equal((await call(patchPassword, apiEvent("PATCH", { enabled: false }, { id }))).status, 200);
    assert.equal((await dav("client:first-pass")).status, 401);
    assert.equal((await dav("client:second-pass")).status, 207);
    assert.equal((await call(patchPassword, apiEvent("PATCH", { enabled: true }, { id }))).status, 200);
    assert.equal((await dav("client:first-pass")).status, 207);

    const edited = await call(patchPassword, apiEvent("PATCH", { note: "Edited", password: "replacement" }, { id }));
    assert.equal(edited.status, 200);
    assert.equal(edited.body.credentials.find((row: { id: string }) => row.id === id).note, "Edited");
    assert.equal((await dav("client:replacement")).status, 207);
    assert.equal((await dav("client:first-pass")).status, 401);
    assert.equal((await call(patchPassword, apiEvent("DELETE", undefined, { id }))).status, 200);
    assert.equal((await dav("client:replacement")).status, 401);
    assert.equal((await dav("client:second-pass")).status, 207);
    assert.equal((await call(getDav, apiEvent("GET"))).body.credentials.length, 1);
    assert.equal((await userRepository.get("owner"))?.davCredentials?.some(row => row.id === id), false);
    assert.equal(listing.mock.callCount(), 0);
  });

  it("seeds untouched legacy DAV ids and honors overrides for rows stored only in the profile", async () => {
    const index = "credential-index:owner:dav";
    await delKey(index);
    const user = await userRepository.getProfile("owner");
    await setJson(keys.user("owner"), {
      ...user,
      davCredentials: [
        { id: "legacy-first", note: "First", createdAt: 1, enabled: true, hash: await sha256Hex("legacy-first") },
        { id: "legacy-second", note: "Second", createdAt: 2, enabled: true, hash: await sha256Hex("legacy-second") },
      ],
    });
    const id = "legacy-first";
    assert.equal((await dav("client:legacy-first")).status, 207);
    assert.equal(await getJson(index), null);
    assert.equal((await call(patchPassword, apiEvent("PATCH", { enabled: false }, { id }))).status, 200);
    assert.equal(await getJson("credential:owner:dav:legacy-first"), null);
    assert.equal(await getJson("credential:owner:dav:legacy-second"), null);
    assert.deepEqual(await getJson(index), ["legacy-first", "legacy-second"]);
    assert.equal((await dav("client:legacy-first")).status, 401);
    assert.equal((await dav("client:legacy-second")).status, 207);
    assert.equal((await call(patchPassword, apiEvent("DELETE", undefined, { id }))).status, 200);
    assert.deepEqual(await getJson(index), ["legacy-second"]);
    assert.equal((await dav("client:legacy-first")).status, 401);
    assert.equal((await userRepository.getDavUser("owner"))?.davCredentials?.length, 1);
  });

  for (const field of ["davPassword", "davPasswordHash"] as const) {
    it(`authenticates the legacy ${field} default and honors disable and revoke overrides`, async () => {
      const index = "credential-index:owner:dav";
      const credential = "credential:owner:dav:default";
      await delKey(index);
      await delKey(`revoked:${credential}`);
      await delKey(`enabled:${credential}`);
      const user = await userRepository.getProfile("owner");
      await setJson(keys.user("owner"), {
        ...user,
        [field]: field === "davPassword" ? "default-pass" : await sha256Hex("default-pass"),
      });
      assert.equal((await dav("client:default-pass")).status, 207);
      const params = { id: "default" };
      assert.equal((await call(patchPassword, apiEvent("PATCH", { enabled: false }, params))).status, 200);
      assert.deepEqual(await getJson(index), ["default"]);
      assert.equal(await getJson(credential), null);
      assert.equal((await dav("client:default-pass")).status, 401);
      assert.equal((await call(patchPassword, apiEvent("PATCH", { enabled: true }, params))).status, 200);
      assert.equal((await dav("client:default-pass")).status, 207);
      assert.equal((await call(patchPassword, apiEvent("DELETE", undefined, params))).status, 200);
      assert.deepEqual(await getJson(index), []);
      assert.equal((await dav("client:default-pass")).status, 401);
      assert.deepEqual((await userRepository.getDavUser("owner"))?.davCredentials, []);
      await setJson(keys.user("owner"), user);
    });
  }

  it("accepts any username with a valid password and keeps the old username working", async () => {
    await call(postPassword, apiEvent("POST", { note: "主", password: "valid-pass" }));
    const first = await call(getDav, apiEvent("GET"));
    assert.equal(first.body.username, "folder");
    assert.equal(await getJson(keys.davDisplayName()), null);
    for (const name of ["owner", "ada", "not-a-user"]) {
      assert.equal((await dav(`${name}:valid-pass`)).status, 207);
    }
    assert.equal((await dav("not-a-user:wrong-pass")).status, 401);

    const renamed = await call(patchDav, apiEvent("PATCH", { username: "hint-name" }));
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.username, "hint-name");
    assert.deepEqual(await getJson(keys.davDisplayName()), { username: "hint-name" });
    assert.equal((await dav("owner:valid-pass")).status, 207);
    assert.equal((await dav("hint-name:valid-pass")).status, 207);
    assert.equal((await dav("hint-name:wrong-pass")).status, 401);
  });

  it("displays the friendly name for a legacy UUID default and preserves explicit names", async () => {
    const uuid = "26a92897-7521-4a2d-b73e-8ee52f11edad";
    const customUuid = "184a544d-603d-4c6a-92e9-dadb8a946abd";
    await userRepository.create({ id: uuid, name: "Legacy owner", createdAt: 1 });
    const legacyEvent = { ...apiEvent("GET"), _session: { user: { id: uuid, name: "Legacy owner" } } };

    await setJson(keys.davDisplayName(), uuid);
    assert.equal((await call(getDav, legacyEvent)).body.username, "folder");
    for (const custom of ["my-dav-client", customUuid]) {
      await setJson(keys.davDisplayName(), custom);
      assert.equal((await call(getDav, legacyEvent)).body.username, custom);
    }

    assert.equal((await call(patchDav, apiEvent("PATCH", { username: uuid }))).status, 200);
    assert.equal((await call(getDav, legacyEvent)).body.username, uuid);
  });

  it("records only the matched password and skips writes for one hour", async (t) => {
    const first = await call(postPassword, apiEvent("POST", { note: "Used", password: "track-me" }));
    await call(postPassword, apiEvent("POST", { note: "Unused", password: "unused" }));
    const id = first.body.settings.credentials[0].id as string;
    const writes = t.mock.method(kv, "set");
    const countWrites = () => writes.mock.calls.filter(({ arguments: [key] }) => key.startsWith("dav:usage:")).length;
    const now = Date.now();
    const clock = t.mock.method(Date, "now", () => now);
    const lastUsed = async () => (await call(getDav, apiEvent("GET"))).body.credentials
      .map((credential: { lastUsedAt: number | null }) => credential.lastUsedAt);

    assert.deepEqual(await lastUsed(), [null, null]);
    assert.equal((await dav("any:wrong")).status, 401);
    assert.equal(countWrites(), 0);

    assert.equal((await dav("any:track-me")).status, 207);
    assert.deepEqual(await lastUsed(), [now, null]);
    assert.equal(countWrites(), 1);
    clock.mock.mockImplementation(() => now + 3_600_000);
    assert.equal((await dav("any:track-me")).status, 207);
    assert.deepEqual(await lastUsed(), [now, null]);
    assert.equal(countWrites(), 1);
    clock.mock.mockImplementation(() => now + 3_600_001);
    assert.equal((await dav("any:track-me")).status, 207);
    assert.deepEqual(await lastUsed(), [now + 3_600_001, null]);
    assert.equal(countWrites(), 2);

    await call(patchPassword, apiEvent("PATCH", { password: "replacement" }, { id }));
    assert.deepEqual(await lastUsed(), [null, null]);
    assert.equal((await dav("any:replacement")).status, 207);
    assert.deepEqual(await lastUsed(), [now + 3_600_001, null]);
    assert.equal(countWrites(), 3);
  });

  it("returns DAV success while a usage write is pending and tolerates its failure", { timeout: 3000 }, async (t) => {
    await call(postPassword, apiEvent("POST", { note: "Used", password: "track-me" }));
    const originalSet = kv.set.bind(kv);
    let failWrite!: (error: Error) => void;
    let startWrite!: () => void;
    const writeStarted = new Promise<void>((resolve) => { startWrite = resolve; });
    const writes = t.mock.method(kv, "set", async (key: string, value: unknown, opts?: { ttl?: number }) => {
      if (key.startsWith("dav:usage:")) {
        return new Promise<void>((_, reject) => {
          failWrite = reject;
          startWrite();
        });
      }
      return originalSet(key, value, opts);
    });
    const background: Promise<void>[] = [];
    const event = {
      ...davEvent("any:track-me"),
      context: { waitUntil: (task: Promise<void>) => background.push(task) },
    };

    await handleDav(event);
    assert.equal(event.status, 207);
    assert.equal(background.length, 1);
    await writeStarted;
    failWrite(new Error("usage write failed"));
    await Promise.all(background);
    assert.equal(writes.mock.calls.some(({ arguments: [key] }) => key.startsWith("dav:usage:")), true);
    assert.equal((await call(getDav, apiEvent("GET"))).body.credentials[0].lastUsedAt, null);
  });

  it("keeps the DAV username when the admin account changes", async () => {
    await call(patchDav, apiEvent("PATCH", { username: "hint-name" }));
    const user = await userRepository.get("owner");
    assert.ok(user);
    await userRepository.update({ ...user, name: "Renamed Admin", davUsername: "renamed-admin" });
    process.env.NUXT_ADMIN_PASSWORD_HASH = await hashPassword("brand-new-admin");
    assert.deepEqual(await getJson(keys.davDisplayName()), { username: "hint-name" });
    const again = await call(getDav, apiEvent("GET"));
    assert.equal(again.body.username, "hint-name");
    const stored = await userRepository.get("owner");
    assert.equal(JSON.stringify(stored).includes("hint-name"), false);
    assert.equal(stored?.name, "Renamed Admin");
    assert.equal(stored?.davUsername, "renamed-admin");
  });

  it("rejects an empty password and a missing storage secret", async () => {
    assert.equal((await call(postPassword, apiEvent("POST", { note: "空", password: "" }))).status, 400);
    const made = await call(postPassword, apiEvent("POST", { note: "有", password: "a" }));
    const id = made.body.settings.credentials[0].id as string;
    assert.equal((await call(patchPassword, apiEvent("PATCH", { password: "" }, { id }))).status, 400);
    assert.equal((await dav("u:a")).status, 207);

    const previous = process.env.NUXT_STORAGE_SECRET;
    delete process.env.NUXT_STORAGE_SECRET;
    delete process.env.NUXT_SESSION_PASSWORD;
    try {
      const blocked = await call(postPassword, apiEvent("POST", { note: "缺", password: "should-not-land" }));
      assert.equal(blocked.status, 503);
      const stored = await userRepository.get("owner");
      assert.equal(JSON.stringify(stored).includes("should-not-land"), false);
      assert.equal(stored?.davCredentials?.some((item) => item.note === "缺"), false);
      const hidden = await call(getDav, apiEvent("GET"));
      assert.equal(hidden.body.credentials[0].password, null);
      assert.equal(hidden.body.credentials[0].viewable, false);
      assert.equal((await dav("u:a")).status, 401);
    } finally {
      process.env.NUXT_STORAGE_SECRET = previous;
    }
    assert.equal((await dav("u:a")).status, 207);
  });
});
