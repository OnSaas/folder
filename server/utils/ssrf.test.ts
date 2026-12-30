import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_WEBHOOK_EVENTS } from "../../shared/webhooks";
import { validateWebhookUrl } from "../notifications/delivery";
import { saveWebhook } from "../notifications/store";
import { assertSafeUrl, UnsafeUrlError, workerLookup } from "./ssrf";

type CallRecord = { url: URL; init?: RequestInit };

function toUrl(input: RequestInfo | URL): URL {
  if (input instanceof URL) return input;
  if (typeof input === "string") return new URL(input);
  return new URL(input.url);
}

test("workerLookup falls back to secondary provider when primary throws or returns non-200 without querying third", async () => {
  for (const primaryMode of ["throw", "http502", "nxdomain"] as const) {
    const calls: CallRecord[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = toUrl(input);
      calls.push({ url, init });
      assert.notEqual(init?.redirect, "error");
      assert.equal(init?.redirect, "manual");
      assert.equal(new Headers(init?.headers).get("accept"), "application/dns-json");
      assert.ok(init?.signal);

      if (url.origin === "https://cloudflare-dns.com") {
        if (primaryMode === "throw") throw new TypeError("network failure");
        if (primaryMode === "http502") return new Response("bad gateway", { status: 502 });
        return Response.json({ Status: 3 });
      }
      if (url.origin === "https://dns.google") {
        assert.equal(url.pathname, "/resolve");
        assert.equal(url.searchParams.get("name"), "hook.example.com");
        const type = url.searchParams.get("type");
        if (type === "1") {
          return Response.json({ Status: 0, Answer: [{ type: 1, data: "93.184.216.34" }] });
        }
        if (type === "28") {
          return Response.json({ Status: 0, Answer: [{ type: 28, data: "2606:2800:220:1:248:1893:25c8:1946" }] });
        }
      }
      assert.fail(`unexpected provider queried: ${url.href}`);
    };

    const addresses = await workerLookup("hook.example.com", mockFetch);
    assert.deepEqual(addresses, ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]);
    assert.equal(calls.some(call => call.url.origin === "https://dns.adguard-dns.com"), false);
    assert.equal(calls.filter(call => call.url.origin === "https://dns.google").length, 2);
  }
});

test("workerLookup throws when all providers fail and assertSafeUrl rejects with DNS lookup failed", async () => {
  const seenOrigins: string[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = toUrl(input);
    seenOrigins.push(url.origin);
    assert.notEqual(init?.redirect, "error");
    assert.equal(init?.redirect, "manual");
    if (url.origin === "https://cloudflare-dns.com") throw new Error("connect timeout");
    if (url.origin === "https://dns.google") return new Response("unavailable", { status: 503 });
    if (url.origin === "https://dns.adguard-dns.com") return Response.json({ Status: 2 });
    assert.fail(`unexpected origin: ${url.origin}`);
  };

  await assert.rejects(() => workerLookup("down.example.com", mockFetch), /DNS lookup failed|unavailable|timeout/);
  assert.deepEqual([...new Set(seenOrigins)], [
    "https://cloudflare-dns.com",
    "https://dns.google",
    "https://dns.adguard-dns.com",
  ]);
  // No retry loop: at most A + AAAA (2 requests) per provider.
  for (const origin of ["https://cloudflare-dns.com", "https://dns.google", "https://dns.adguard-dns.com"]) {
    assert.ok(seenOrigins.filter(item => item === origin).length <= 2);
  }

  await assert.rejects(
    () => assertSafeUrl("https://down.example.com/secret/hook?token=abc", {
      lookup: host => workerLookup(host, mockFetch),
    }),
    (error: unknown) => {
      assert.ok(error instanceof UnsafeUrlError);
      assert.equal(error.message, "DNS lookup failed for endpoint host down.example.com");
      assert.doesNotMatch(error.message, /secret|token/);
      return true;
    },
  );

  // Distinguish empty DNS answer from lookup failure.
  await assert.rejects(
    () => assertSafeUrl("https://empty.example.com/secret/hook?token=abc", {
      lookup: async () => [],
    }),
    (error: unknown) => {
      assert.ok(error instanceof UnsafeUrlError);
      assert.equal(error.message, "No DNS addresses found for endpoint host empty.example.com");
      assert.doesNotMatch(error.message, /secret|token/);
      return true;
    },
  );
});

test("assertSafeUrl rejects private and mixed public+private DNS answers", async () => {
  for (const answers of [
    ["192.168.1.1"],
    ["104.21.68.191", "192.168.1.1"],
    ["104.21.68.191", "172.16.0.1"],
    ["2606:4700:3030::6815:44bf", "fc00::1"],
  ]) {
    await assert.rejects(
      () => assertSafeUrl("https://internal.example.com/webhook", {
        lookup: async () => answers,
      }),
      (error: unknown) => {
        assert.ok(error instanceof UnsafeUrlError);
        assert.match(error.message, /resolves to a private or reserved address/);
        assert.doesNotMatch(error.message, /\/webhook/);
        return true;
      },
    );
  }
});

test("assertSafeUrl and validateWebhookUrl allow push.outtw.com Cloudflare A and AAAA answers", async () => {
  const mockFetch: typeof fetch = async (input, init) => {
    const url = toUrl(input);
    assert.notEqual(init?.redirect, "error");
    assert.equal(init?.redirect, "manual");
    assert.equal(url.origin, "https://cloudflare-dns.com");
    assert.equal(url.searchParams.get("name"), "push.outtw.com");
    const type = url.searchParams.get("type");
    if (type === "1") {
      return Response.json({
        Status: 0,
        Answer: [
          { type: 1, data: "104.21.68.191" },
          { type: 1, data: "172.67.198.9" },
        ],
      });
    }
    return Response.json({
      Status: 0,
      Answer: [
        { type: 28, data: "2606:4700:3030::6815:44bf" },
      ],
    });
  };

  const lookup = (host: string) => workerLookup(host, mockFetch);
  const parsed = await assertSafeUrl("https://push.outtw.com/v1/push", { publicOnly: true, lookup });
  assert.equal(parsed.href, "https://push.outtw.com/v1/push");
  const validated = await validateWebhookUrl("https://push.outtw.com/v1/push", lookup);
  assert.equal(validated.hostname, "push.outtw.com");
});

test("workerLookup treats 3xx redirect responses as provider failure, never uses redirect:error, and falls back", async () => {
  const seenInits: Array<RequestInit | undefined> = [];
  const seenUrls: string[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = toUrl(input);
    seenUrls.push(url.href);
    seenInits.push(init);
    assert.notEqual(init?.redirect, "error");
    assert.equal(init?.redirect, "manual");

    if (url.origin === "https://cloudflare-dns.com") {
      return new Response(null, {
        status: 302,
        headers: { Location: "https://evil.example.com/dns-query" },
      });
    }
    if (url.origin === "https://dns.google") {
      return new Response(null, {
        status: 301,
        headers: { Location: "https://127.0.0.1/resolve" },
      });
    }
    if (url.origin === "https://dns.adguard-dns.com") {
      assert.equal(url.pathname, "/resolve");
      const type = url.searchParams.get("type");
      return Response.json({
        Status: 0,
        Answer: type === "1"
          ? [{ type: 1, data: "104.21.68.191" }]
          : [{ type: 28, data: "2606:4700:3030::6815:44bf" }],
      });
    }
    assert.fail(`unexpected redirect target or provider queried: ${url.href}`);
  };

  const addresses = await workerLookup("push.outtw.com", mockFetch);
  assert.deepEqual(addresses, ["104.21.68.191", "2606:4700:3030::6815:44bf"]);
  assert.ok(seenInits.length > 0 && seenInits.every(init => init?.redirect === "manual"));
  assert.equal(seenUrls.some(href => href.includes("evil.example.com") || href.includes("127.0.0.1")), false);
});

test("saveWebhook surfaces UnsafeUrlError reason without leaking full URL or path", async context => {
  const globals = globalThis as typeof globalThis & {
    WebSocketPair?: unknown;
    createError?: (options: { status: number; message: string }) => Error;
  };
  const oldCreateError = globals.createError;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "WebSocketPair");
  globals.createError = options => Object.assign(new Error(options.message), options);
  Object.defineProperty(globalThis, "WebSocketPair", { value: class {}, configurable: true });
  context.after(() => {
    globals.createError = oldCreateError;
    if (descriptor) Object.defineProperty(globalThis, "WebSocketPair", descriptor);
    else Reflect.deleteProperty(globalThis, "WebSocketPair");
  });

  context.mock.method(globalThis, "fetch", async () => Response.json({ Status: 0, Answer: [] }));
  await assert.rejects(
    () => saveWebhook([], undefined, {
      name: "Hook",
      url: "https://example.com/secret-path?token=topsecret",
      enabled: true,
      events: DEFAULT_WEBHOOK_EVENTS,
    }),
    (error: unknown) => {
      const err = error as { status?: number; message?: string };
      assert.equal(err.status, 400);
      assert.equal(err.message, "Use a public HTTPS webhook URL: No DNS addresses found for endpoint host example.com");
      assert.doesNotMatch(err.message ?? "", /secret-path|topsecret/);
      return true;
    },
  );

  context.mock.method(globalThis, "fetch", async () => new Response("bad", { status: 502 }));
  await assert.rejects(
    () => saveWebhook([], undefined, {
      name: "Hook",
      url: "https://example.com/secret-path?token=topsecret",
      enabled: true,
      events: DEFAULT_WEBHOOK_EVENTS,
    }),
    (error: unknown) => {
      const err = error as { status?: number; message?: string };
      assert.equal(err.status, 400);
      assert.equal(err.message, "Use a public HTTPS webhook URL: DNS lookup failed for endpoint host example.com");
      assert.doesNotMatch(err.message ?? "", /secret-path|topsecret/);
      return true;
    },
  );

  context.mock.method(globalThis, "fetch", async (input: URL) => {
    const type = new URL(String(input)).searchParams.get("type");
    return Response.json({
      Status: 0,
      Answer: type === "1" ? [{ type: 1, data: "192.168.1.1" }] : [],
    });
  });
  await assert.rejects(
    () => saveWebhook([], undefined, {
      name: "Hook",
      url: "https://example.com/secret-path?token=topsecret",
      enabled: true,
      events: DEFAULT_WEBHOOK_EVENTS,
    }),
    (error: unknown) => {
      const err = error as { status?: number; message?: string };
      assert.equal(err.status, 400);
      assert.equal(
        err.message,
        "Use a public HTTPS webhook URL: Endpoint host example.com resolves to a private or reserved address (192.168.1.1)",
      );
      assert.doesNotMatch(err.message ?? "", /secret-path|topsecret/);
      return true;
    },
  );
});
