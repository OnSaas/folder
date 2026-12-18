import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createError } from "h3";
import { TELEGRAM_WEBHOOK_PATH } from "../../shared/telegram";
import { notificationForRun } from "../notifications/delivery";
import { keys } from "../storage/keys";
import { setKvOverride } from "../storage/kv";
import { MemoryKv } from "../storage/memory";
import type { SyncRun } from "../storage/types";
import { MemoryFolderBucket } from "../sync/r2-memory";
import { shouldProtectApi } from "../utils/api-guard";
import { messageBody, telegramApi } from "./api";
import { commandReply, parseCommand, readMessage } from "./commands";
import { dispatchTelegram, notificationText, telegramRecipient } from "./notify";
import { authorizeUpdate, changeTelegram, telegramView } from "./settings";
import { BIND_TTL, consumeBindCode, createBindCode, editSettings, matchesSecret, readDelivery, readSettings, recordDelivery } from "./state";
import { MAX_UPDATE_BYTES, readUpdate } from "./webhook";

const token = "123456:synthetic_fixture_token_only";
const token2 = "123457:another_synthetic_fixture_token";
const origin = "https://folder.example.test";
const fixtureTime = Date.UTC(2026, 11, 17);

function setup(context: TestContext) {
  const globals = globalThis as typeof globalThis & { __env__?: object; createError?: typeof createError };
  const old = globals.__env__;
  const oldCreateError = globals.createError;
  const oldSecret = process.env.NUXT_STORAGE_SECRET;
  const kv = new MemoryKv();
  globals.__env__ = { BLOB: new MemoryFolderBucket() };
  globals.createError = createError;
  process.env.NUXT_STORAGE_SECRET = "fixture-only-encryption-key";
  setKvOverride(kv);
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  let status = 200;
  context.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://api.telegram.org");
    assert.equal(init.redirect, "error");
    assert.ok(init.signal);
    calls.push({ method: url.pathname.split("/").at(-1)!, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ ok: status === 200 }), { status });
  });
  context.after(() => {
    globals.__env__ = old;
    globals.createError = oldCreateError;
    if (oldSecret === undefined) delete process.env.NUXT_STORAGE_SECRET;
    else process.env.NUXT_STORAGE_SECRET = oldSecret;
    setKvOverride(null);
  });
  return { kv, calls, fail: () => { status = 403; } };
}

async function configure() {
  await changeTelegram({ action: "save", token, enabled: true, events: ["sync.completed", "sync.failed"] }, origin);
  return (await readSettings()).connection!;
}

test("bind codes expire, reject wrong input and are consumed atomically on rebind", async context => {
  setup(context);
  const connection = await configure();
  const result = await changeTelegram({ action: "bind" }, origin);
  assert.match(result.code!, /^[a-f0-9]{16}$/);
  assert.equal(await consumeBindCode(connection, "0000000000000000", { id: "1" }), false);
  assert.equal(await consumeBindCode(connection, result.code!, { id: "1" }, () => Date.now() + BIND_TTL), false);
  const results = await Promise.all([
    consumeBindCode(connection, result.code!, { id: "2", username: "fixture" }),
    consumeBindCode(connection, result.code!, { id: "3" }),
  ]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await consumeBindCode(connection, result.code!, { id: "4" }), false);
  assert.equal((await telegramView()).bindExpiresAt, null);
  const next = await changeTelegram({ action: "bind" }, origin);
  assert.equal(await consumeBindCode(connection, next.code!, { id: "5" }), true);
  assert.deepEqual((await telegramView()).chat, { id: "5" });
  const generated = await createBindCode(500);
  assert.equal(generated.bind.expiresAt, 500 + BIND_TTL);
  assert.notEqual(generated.bind.digest, generated.code);
});

test("only the exact webhook is public and the encrypted secret authorizes updates", async context => {
  const { kv, calls } = setup(context);
  const connection = await configure();
  assert.equal(shouldProtectApi(TELEGRAM_WEBHOOK_PATH), false);
  assert.equal(shouldProtectApi(TELEGRAM_WEBHOOK_PATH + "/extra"), true);
  assert.equal(shouldProtectApi("/api/settings/telegram/token"), true);
  const { url, secret_token } = calls[0]!.body;
  assert.equal(url, origin + TELEGRAM_WEBHOOK_PATH);
  const secret = String(secret_token);
  const packed = await kv.get<{ token: string; secret: string }>(keys.telegram(connection));
  assert.match(packed!.token, /^v2\.[a-f0-9]{32}\./);
  assert.match(packed!.secret, /^v2\.[a-f0-9]{32}\./);
  assert.ok(!JSON.stringify(packed).includes(token));
  assert.ok(!JSON.stringify(packed).includes(secret));
  assert.equal(await authorizeUpdate(undefined), null);
  assert.equal(await authorizeUpdate("wrong"), null);
  assert.equal(await matchesSecret(secret.slice(0, -1) + "_", secret), false);
  assert.deepEqual(await authorizeUpdate(secret), { connection, token });
  assert.equal(JSON.stringify(await telegramView()).includes(token), false);
  await changeTelegram({ action: "unbind" }, origin);
  assert.equal(calls.at(-1)?.method, "deleteWebhook");
  assert.equal(await authorizeUpdate(secret), null);
  await changeTelegram({ action: "bind" }, origin);
  assert.equal(calls.at(-1)?.method, "setWebhook");
  assert.equal(await authorizeUpdate(secret), null);
  await changeTelegram({ action: "save", token: token2, enabled: true, events: [] }, origin);
  assert.deepEqual(calls.slice(-2).map(call => call.method), ["setWebhook", "deleteWebhook"]);
  assert.equal((await telegramView()).chat, null);
  await changeTelegram({ action: "save", enabled: false, events: [] }, origin);
  assert.equal(calls.at(-1)?.method, "deleteWebhook");
  await changeTelegram({ action: "remove" }, origin);
  assert.equal((await kv.keys()).length, 0);
});

test("registration failure leaves previous credentials active and settings leases exclude concurrent edits", async context => {
  const { fail, calls, kv } = setup(context);
  const connection = await configure();
  const secret = String(calls[0]!.body.secret_token);
  fail();
  await assert.rejects(changeTelegram({ action: "save", token: token2, enabled: true, events: [] }, origin), { statusCode: 502 });
  assert.deepEqual(await authorizeUpdate(secret), { connection, token });
  assert.equal((await kv.keys()).length, 1);
  await editSettings(async () => {
    await assert.rejects(changeTelegram({ action: "remove" }, origin), { statusCode: 409 });
  });
});

test("non-message, group, malformed and oversized updates are ignored", async () => {
  const stream = (chunks: string[]) => new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
  assert.equal(await readUpdate(stream(["x".repeat(MAX_UPDATE_BYTES), "z"])), null);
  assert.equal(await readUpdate(stream(["{"])), null);
  assert.equal(readMessage(await readUpdate(stream(['{"callback_query":{}}']))), null);
  assert.equal(readMessage({ message: { text: "/status", chat: { id: 8, type: "group" } } }), null);
  assert.deepEqual(readMessage(await readUpdate(stream(['{"message":{"text":"/help","chat":{"id":8,', '"type":"private"}}}']))), {
    chat: { id: "8", username: undefined }, text: "/help",
  });
});

test("commands protect unbound chats and dispatch only to the appropriate services", async () => {
  assert.deepEqual(parseCommand(" /SYNC@FolderBot Nightly Files "), { name: "sync", argument: "Nightly Files" });
  assert.equal(parseCommand("hi"), null);
  const calls: string[] = [];
  let runState: "started" | "running" = "started";
  const services = {
    bind: async (code: string) => { calls.push("bind"); return code === "fixture"; },
    tasks: async () => { calls.push("tasks"); return [{ id: "a", name: "Nightly Files" }]; },
    status: async () => { calls.push("status"); return [{ id: "a", name: "Nightly Files", last: { status: "success", time: fixtureTime }, active: "running" }]; },
    run: async (id: string) => { calls.push(id); return runState; },
    usage: async () => { calls.push("usage"); return [{ name: "System", used: 2048, total: 1048576 }]; },
    search: async (keyword: string) => {
      calls.push(keyword);
      return Array.from({ length: 11 }, (_, i) => ({ name: `test${i}`, path: "/dir", type: "file", size: 1024 }));
    },
  };
  const reply = (text: string, bound = "2") => commandReply({ chat: { id: "1" }, text }, bound, services);
  for (const command of ["/status", "/usage", "/search test", "/sync 1", "/help"]) {
    assert.match(await reply(command), /请在 Folder 设置生成绑定码/);
  }
  assert.deepEqual(calls, []);
  assert.match(await reply("/start fixture"), /已绑定/);
  assert.match(await reply("/bind bad"), /无效/);
  assert.match(await reply("/status", "1"), /运行中.*已完成.*08:00:00/);
  assert.match(await reply("/sync", "1"), /1\. Nightly Files/);
  assert.match(await reply("/sync Nightly Files", "1"), /已启动/);
  runState = "running";
  assert.match(await reply("/sync 1", "1"), /正在运行/);
  assert.match(await reply("/sync 99", "1"), /未找到/);
  assert.match(await reply("/usage", "1"), /2\.00 KB \/ 1\.00 MB/);
  const search = await reply("/search test", "1");
  assert.equal(search.split("\n").length, 10);
  assert.match(search, /test0｜\/dir｜1\.00 KB/);
  assert.match(await reply("/what", "1"), /\/help/);
  assert.deepEqual(calls, ["bind", "bind", "status", "tasks", "tasks", "a", "tasks", "a", "tasks", "usage", "test"]);
});

const run: SyncRun = {
  schemaVersion: 1, id: "fixture-run", jobId: "job", trigger: "manual", mode: "copy", status: "success",
  startedAt: fixtureTime, finishedAt: fixtureTime + 10, phase: "done", errors: [],
  stats: { copied: 2, skipped: 3, failed: 1, deleted: 0, scanned: 6, bytes: 2048 },
};

test("notifications use event selection, plain text, Singapore time and concurrent run claims", async context => {
  const { calls } = setup(context);
  const connection = await configure();
  const { code } = await changeTelegram({ action: "bind" }, origin);
  await consumeBindCode(connection, code!, { id: "5" });
  const success = notificationForRun(run, "Nightly <&>")!;
  assert.match(notificationText(success), /Nightly <&>[\s\S]*复制 2｜失败 1｜跳过 3[\s\S]*2\.00 KB[\s\S]*08:00:00/);
  const revision = (await telegramRecipient(success))!;
  assert.ok(revision);
  assert.equal(await telegramRecipient(notificationForRun({ ...run, status: "partial" }, "N")!), revision);
  assert.equal(await telegramRecipient(notificationForRun({ ...run, status: "cancelled" }, "N")!), undefined);
  assert.equal(await telegramRecipient(notificationForRun({ ...run, trigger: "immediate" }, "N")!), undefined);
  await Promise.all([dispatchTelegram(success, revision), dispatchTelegram(success, revision)]);
  await dispatchTelegram(success, revision);
  const sends = calls.filter(call => call.method === "sendMessage");
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0]!.body, messageBody("5", notificationText(success)));
  assert.equal("parse_mode" in sends[0]!.body, false);
  await changeTelegram({ action: "test" }, origin);
  assert.match(String(calls.at(-1)?.body.text), /Folder 测试消息/);
  assert.equal(calls.filter(call => call.method === "sendMessage").length, 2);
});

test("notification retries have a hard cap, no redirects and increasing backoff", async () => {
  const backoff: number[] = [];
  let calls = 0;
  const fetcher: typeof fetch = async (input, init) => {
    calls++;
    assert.equal(new URL(String(input)).origin, "https://api.telegram.org");
    assert.equal(init?.redirect, "error");
    assert.ok(init?.signal);
    return new Response(null, { status: 429 });
  };
  const sleep = async (ms: number) => { backoff.push(ms); };
  assert.equal((await telegramApi(token, "sendMessage", {}, { retry: true, fetcher, sleep })).httpStatus, 429);
  assert.equal(calls, 3);
  assert.deepEqual(backoff, [1000, 2000]);
  await telegramApi(token, "sendMessage", {}, { fetcher, sleep });
  assert.equal(calls, 4);
  await telegramApi(token + "/escape", "sendMessage", {}, { fetcher, sleep });
  assert.equal(calls, 4);
});

test("a request or response body stalled beyond ten seconds is aborted", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  let signal: AbortSignal | undefined;
  const pending = telegramApi(token, "sendMessage", {}, {
    fetcher: async (_, init) => {
      signal = init?.signal ?? undefined;
      return new Response(new ReadableStream({ start() {} }));
    },
  });
  context.mock.timers.tick(10_000);
  assert.equal((await pending).reason, "timeout");
  assert.equal(signal?.aborted, true);
});

test("five consecutive failed notifications auto-disable delivery and resume clears the streak", async context => {
  const { fail, calls } = setup(context);
  const connection = await configure();
  const { code } = await changeTelegram({ action: "bind" }, origin);
  await consumeBindCode(connection, code!, { id: "5" });
  const notice = notificationForRun(run, "N")!;
  const revision = (await telegramRecipient(notice))!;
  const ok = { ok: true, httpStatus: 200, time: new Date().toISOString() };
  const failed = { ...ok, ok: false, httpStatus: 403 };
  await recordDelivery(revision, failed);
  await recordDelivery(revision, ok);
  fail();
  for (let i = 1; i <= 5; i++) {
    await dispatchTelegram({ ...notice, id: `sync:${i}` }, revision);
    assert.equal((await readDelivery(revision)).autoDisabled, i === 5);
  }
  assert.equal(await telegramRecipient(notice), undefined);
  await dispatchTelegram(notice, revision);
  assert.equal(calls.filter(call => call.method === "sendMessage").length, 5);
  await changeTelegram({ action: "test" }, origin);
  assert.equal((await telegramView()).autoDisabled, true);
  const resumed = await changeTelegram({ action: "resume" }, origin);
  assert.equal(resumed.view.autoDisabled, false);
  assert.notEqual(await telegramRecipient(notice), revision);
});
