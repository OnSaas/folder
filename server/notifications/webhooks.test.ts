import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { DEFAULT_WEBHOOK_EVENTS } from "../../shared/webhooks";
import { MemoryKv } from "../storage/memory";
import { setKvOverride } from "../storage/kv";
import type { SyncRun } from "../storage/types";
import { MemoryFolderBucket } from "../sync/r2-memory";
import {
  buildBody, deliver, FAILURE_THRESHOLD, notificationForRun, signBody, testNotification, validateWebhookUrl,
} from "./delivery";
import { dispatchNotification } from "./notify";
import { editWebhooks, readWebhooks, recordDelivery, saveWebhook, webhookView } from "./store";

const lookup = async () => ["8.8.8.8"];

function completedRun(): SyncRun {
  return {
    schemaVersion: 1, id: "run-1", jobId: "job-1", trigger: "manual", mode: "copy", status: "success",
    startedAt: 0, finishedAt: 10, phase: "done", errors: [],
    stats: { copied: 2, skipped: 1, failed: 0, deleted: 0, scanned: 3, bytes: 2048 },
  };
}

test("accepts HTTPS public endpoints and rejects private and reserved destinations", async () => {
  for (const raw of [
    "http://example.com", "https://localhost.", "https://receiver.local", "https://printer",
    "https://127.1", "https://0x7f000001", "https://10.1.2.3", "https://172.31.0.1",
    "https://100.64.0.1", "https://169.254.0.1", "https://192.0.2.1",
    "https://198.51.100.1", "https://203.0.113.1", "https://239.1.2.3", "https://240.0.0.1",
    "https://[::1]", "https://[::ffff:7f00:1]", "https://[fe80::1]", "https://[fc00::1]",
    "https://[ff02::1]", "https://[2001:db8::1]", "https://[2002:a00:1::]", "https://[3fff::1]",
    "https://user:password@example.com", "https://example.com/#fragment", "not a URL",
  ]) await assert.rejects(validateWebhookUrl(raw, lookup), { name: "UnsafeUrlError" }, raw);
  await assert.rejects(validateWebhookUrl("https://example.com", async () => ["8.8.8.8", "192.168.1.1"]));
  assert.equal((await validateWebhookUrl("https://example.com/hook?token=123", lookup)).pathname, "/hook");
  assert.equal((await validateWebhookUrl("https://[2606:4700::1111]")).hostname, "[2606:4700::1111]");
});

test("maps terminal states and builds the complete signed payload", async () => {
  const run = completedRun();
  const notice = notificationForRun(run, "Nightly backup")!;
  const body = buildBody(notice, "site-1");
  assert.deepEqual(JSON.parse(body), {
    id: "sync:run-1", event: "sync.completed", time: "1970-01-01T00:00:00.010Z",
    task: { id: "job-1", name: "Nightly backup", runId: "run-1" }, status: "success",
    stats: run.stats, siteId: "site-1",
  });
  assert.equal(await signBody(body, "密钥"), "sha256=" + createHmac("sha256", "密钥").update(body).digest("hex"));
  for (const [status, event] of [
    ["partial", "sync.failed"], ["blocked", "sync.failed"], ["failed", "sync.failed"], ["cancelled", "sync.cancelled"],
  ] as const) {
    assert.equal(notificationForRun({ ...run, status }, "Job")?.event, event);
  }
  assert.equal(notificationForRun({ ...run, status: "paused" }, "Job"), null);
  assert.equal(notificationForRun({ ...run, status: "paused" }, "Job", true)?.event, "sync.failed");
  assert.equal(notificationForRun({ ...run, trigger: "immediate" }, "Copy")?.event, "transfer.completed");
});

test("retries at most three times with increasing backoff and stable identity", async () => {
  const notice = notificationForRun(completedRun(), "Backup")!;
  const delays: number[] = [];
  const identities: string[] = [];
  const result = await deliver({ url: "https://example.com", secret: "shared" }, notice, "site", {
    lookup,
    sleep: async ms => { delays.push(ms); },
    fetcher: async (_, init) => {
      assert.equal(init?.redirect, "manual");
      assert.ok(init?.signal);
      const headers = new Headers(init.headers);
      assert.equal(headers.get("X-Folder-Signature"), await signBody(String(init.body), "shared"));
      identities.push(headers.get("X-Folder-Delivery")!);
      return new Response(null, { status: 503 });
    },
  });
  assert.deepEqual(delays, [1000, 2000]);
  assert.deepEqual(identities, Array(3).fill(notice.id));
  assert.equal(result.ok, false);
  assert.equal(result.httpStatus, 503);
});

test("tests send once, redirects never follow, and delivery revalidates the URL", async () => {
  let count = 0;
  let code = 503;
  const notice = testNotification();
  const options = {
    lookup,
    fetcher: async (_: unknown, init?: RequestInit) => {
      count++;
      assert.equal(JSON.parse(String(init?.body)).event, "webhook.test");
      return new Response(null, { status: code, headers: { Location: "https://127.0.0.1/" } });
    },
  };
  const target = { url: "https://example.com", secret: "" };
  assert.equal((await deliver(target, notice, "site", { ...options, test: true })).httpStatus, 503);
  assert.equal(count, 1);
  code = 302;
  assert.equal((await deliver(target, notice, "site", options)).httpStatus, 302);
  assert.equal(count, 2);
  assert.equal((await deliver({ ...target, url: "https://127.0.0.1/" }, notice, "site", options)).httpStatus, null);
  assert.equal(count, 2);
});

test("aborts a stalled resolution and never starts a fetch after the deadline", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  let resolve!: (addresses: string[]) => void;
  let fetched = false;
  const pending = deliver({ url: "https://example.com", secret: "" }, testNotification(), "site", {
    test: true,
    lookup: () => new Promise(done => { resolve = done; }),
    fetcher: async () => {
      fetched = true;
      return new Response();
    },
  });
  context.mock.timers.tick(10_000);
  assert.equal((await pending).ok, false);
  resolve(["8.8.8.8"]);
  await new Promise(setImmediate);
  assert.equal(fetched, false);
});

test("queue redelivery and concurrent handlers deduplicate, filter events and avoid delivery KV writes", async context => {
  let writes = 0;
  const kv = new class extends MemoryKv {
    override async set(key: string, value: unknown, options?: { ttl?: number }) {
      writes++;
      return super.set(key, value, options);
    }
  }();
  const env = globalThis as typeof globalThis & { __env__?: Record<string, unknown> };
  const oldEnv = env.__env__;
  const secretEnv = process.env.NUXT_STORAGE_SECRET;
  setKvOverride(kv);
  env.__env__ = { BLOB: new MemoryFolderBucket() };
  process.env.NUXT_STORAGE_SECRET = "local-notification-test";
  context.after(() => {
    setKvOverride(null);
    env.__env__ = oldEnv;
    if (secretEnv === undefined) delete process.env.NUXT_STORAGE_SECRET;
    else process.env.NUXT_STORAGE_SECRET = secretEnv;
  });
  let requests = 0;
  let code = 204;
  context.mock.method(globalThis, "fetch", async () => {
    requests++;
    return new Response(null, { status: code });
  });

  const settings = await editWebhooks(hooks => saveWebhook(hooks, undefined, {
    name: "Backup", url: "https://8.8.8.8/webhook?token=private", enabled: true,
    events: DEFAULT_WEBHOOK_EVENTS, secret: "signing-key",
  }));
  const hook = settings.webhooks[0];
  const recipients = [hook];
  assert.ok(settings.siteId);
  assert.doesNotMatch(JSON.stringify(await readWebhooks()), /private|signing-key|8\.8\.8\.8/);
  assert.equal(writes, 1);
  const notice = notificationForRun(completedRun(), "Backup")!;
  await dispatchNotification({ ...notice, event: "sync.cancelled" }, recipients);
  await dispatchNotification(notice, [{ ...hook, revision: "superseded" }]);
  assert.equal(requests, 0);
  await Promise.all([dispatchNotification(notice, recipients), dispatchNotification(notice, recipients)]);
  assert.equal(requests, 1);
  assert.equal((await webhookView(hook)).lastDelivery?.ok, true);

  code = 400;
  for (let attempt = 1; attempt <= FAILURE_THRESHOLD; attempt++) {
    await dispatchNotification({ ...notice, id: `failure-${attempt}` }, recipients);
    assert.equal((await webhookView(hook)).autoDisabled, attempt === FAILURE_THRESHOLD);
  }
  await dispatchNotification({ ...notice, id: "disabled" }, recipients);
  await recordDelivery(hook, { ok: true, httpStatus: 200, time: new Date().toISOString() }, true);
  assert.equal((await webhookView(hook)).autoDisabled, true);
  assert.equal(requests, FAILURE_THRESHOLD + 1);
  assert.equal(writes, 1);
});
