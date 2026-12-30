import assert from "node:assert/strict";
import { test } from "node:test";
import { deliveryState, readWebhooks } from "../notifications/store";
import { FAILURE_THRESHOLD } from "../notifications/delivery";
import { setKvOverride } from "../storage/kv";
import { MemoryKv } from "../storage/memory";
import { MemoryFolderBucket } from "../sync/r2-memory";
import { shouldProtectApi } from "../utils/api-guard";
import { decryptSecret } from "../utils/storage-secret";
import { acceptsMcpKey, allowsMcpTool, createMcpKey, MCP_KEY_PATTERN } from "./keys";
import { operations } from "./operations";
import { dispatchRpc, PROTOCOL_VERSIONS } from "./protocol";
import { ToolError, type ToolContext } from "./result";

const execute = (name: string, args: Record<string, unknown>) => ({ name, args });
const rpc = (method: string, params?: unknown, id: string | number = 1) =>
  dispatchRpc(JSON.stringify({ jsonrpc: "2.0", id, method, params }), execute, PROTOCOL_VERSIONS[0]);
type Response = Awaited<ReturnType<typeof dispatchRpc>>;
function errorCode(response: Response) {
  return response && "error" in response ? response.error.code : null;
}
function rpcResult(response: Response) {
  assert.ok(response && "result" in response);
  return response.result;
}
const fakeSecret = "unit-test-only encryption secret";

test("MCP keys generate and encrypt, accept valid custom values, and reject invalid values", async () => {
  const generated = await createMcpKey("Generated", undefined, fakeSecret);
  const plain = await decryptSecret(generated.encryptedKey, fakeSecret);
  assert.match(plain, MCP_KEY_PATTERN);
  assert.equal(plain.length, 43);
  const custom = "test-custom-key-for-the-mcp-suite";
  const record = await createMcpKey("Custom", custom, fakeSecret);
  assert.equal(await decryptSecret(record.encryptedKey, fakeSecret), custom);
  assert.equal(JSON.stringify(record).includes(custom), false);
  await assert.rejects(() => createMcpKey("Short", "short", fakeSecret), /Invalid MCP key/);
  await assert.rejects(() => createMcpKey("Whitespace", custom + " ", fakeSecret), /Invalid MCP key/);
  await assert.rejects(() => createMcpKey("Long", "x".repeat(129), fakeSecret), /Invalid MCP key/);
  await assert.rejects(() => createMcpKey("Missing secret", custom, ""), /not configured/);
});

test("MCP key auth rejects missing, incorrect, disabled and wrong-secret credentials", async () => {
  const plain = "test-custom-key-for-the-mcp-suite";
  const record = await createMcpKey("Test", plain, fakeSecret);
  assert.equal(acceptsMcpKey([record], undefined, fakeSecret), false);
  assert.equal(acceptsMcpKey([record], "x".repeat(plain.length), fakeSecret), false);
  assert.equal(acceptsMcpKey([{ ...record, enabled: false }], plain, fakeSecret), false);
  assert.equal(acceptsMcpKey([record], plain, "different local secret"), false);
  assert.equal(acceptsMcpKey([record], plain, fakeSecret), true);
  assert.equal(shouldProtectApi("/mcp"), false);
  assert.equal(shouldProtectApi("/api/user/mcp-keys"), true);
});

test("initialize negotiates a supported version, ping responds and notifications cause no side effects", async () => {
  for (const protocolVersion of [...PROTOCOL_VERSIONS, "unsupported"]) {
    const response = await rpc("initialize", { protocolVersion }, "init");
    assert.deepEqual(response, { jsonrpc: "2.0", id: "init", result: {
      protocolVersion: protocolVersion === "unsupported" ? PROTOCOL_VERSIONS[0] : protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "Folder", version: "1.0.0" },
    } });
  }
  assert.deepEqual(await rpc("ping"), { jsonrpc: "2.0", id: 1, result: {} });
  for (const method of ["notifications/initialized", "tools/call"]) {
    const response = await dispatchRpc(JSON.stringify({ jsonrpc: "2.0", method }),
      () => assert.fail("Notifications must not execute tools"));
    assert.equal(response, null);
  }
});

test("RPC errors distinguish parse, invalid request, method and params", async () => {
  assert.equal(errorCode(await dispatchRpc("{", execute)), -32700);
  assert.equal(errorCode(await dispatchRpc("[]", execute)), -32600);
  assert.equal(errorCode(await rpc("missing")), -32601);
  assert.equal(errorCode(await rpc("tools/call", [])), -32602);
  assert.equal(errorCode(await rpc("initialize", {})), -32602);
  assert.equal(errorCode(await rpc("tools/call", { name: "unknown" })), -32602);
});

test("tool catalog has unique snake_case tools and closed input schemas", async () => {
  const response = await rpc("tools/list");
  const list = (rpcResult(response) as { tools: Array<{ name: string; inputSchema: { type: string; additionalProperties: boolean }; description: string }> }).tools;
  assert.equal(list.length, 38);
  assert.equal(new Set(list.map(tool => tool.name)).size, list.length);
  for (const { name, inputSchema, description } of list) {
    assert.match(name, /^[a-z]+(?:_[a-z]+)+$/);
    assert.equal(inputSchema.type, "object");
    assert.equal(inputSchema.additionalProperties, false);
    assert.ok(description.length > 10);
  }
});

test("tool arguments, nested settings and danger confirmations are validated before execution", async () => {
  const invalid = [
    { name: "file_stat", arguments: {} },
    { name: "file_list", arguments: { limit: 101 } },
    { name: "file_list", arguments: null },
    { name: "file_list", arguments: { unexpected: true } },
    { name: "sync_create", arguments: { targetStorageId: "test", schedule: { kind: "interval" } } },
    { name: "settings_update", arguments: { autoclean: { logsEnabled: "yes" } } },
    { name: "settings_update", arguments: { __proto__: null, locale: "en", autoclean: { logsEnabled: true } } },
    { name: "index_rebuild", arguments: { confirm: false } },
    { name: "sync_record_delete", arguments: { id: "test" } },
    { name: "webdav_password_delete", arguments: { id: "test", confirm: "true" } },
  ];
  for (const params of invalid) assert.equal(errorCode(await rpc("tools/call", params)), -32602);
  const response = await rpc("tools/call", { name: "index_rebuild", arguments: { confirm: true } });
  assert.deepEqual((rpcResult(response) as { structuredContent?: unknown }).structuredContent, { name: "index_rebuild", args: { confirm: true } });
});

test("tool results preserve text compatibility and sanitize backend errors", async () => {
  const raw = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "storage_list" } });
  const result = await dispatchRpc(raw, execute);
  assert.deepEqual(rpcResult(result), { content: [{ type: "text", text: '{"name":"storage_list","args":{}}' }] });
  const failure = await dispatchRpc(raw, () => { throw new Error("sensitive provider error"); });
  assert.deepEqual(rpcResult(failure), {
    isError: true, content: [{ type: "text", text: '{"message":"The operation failed"}' }],
  });
  const known = await dispatchRpc(raw, () => { throw new ToolError("Storage not found"); });
  assert.match(JSON.stringify(known), /Storage not found/);
});

test("webhook MCP permissions match settings_get and settings_update tiers", () => {
  assert.equal(allowsMcpTool("file-read", "webhook_list"), true);
  assert.equal(allowsMcpTool("file-write", "webhook_list"), true);
  assert.equal(allowsMcpTool("credential-admin", "webhook_list"), true);
  for (const tool of ["webhook_add", "webhook_test"] as const) {
    assert.equal(allowsMcpTool("file-read", tool), false);
    assert.equal(allowsMcpTool("file-write", tool), allowsMcpTool("file-write", "settings_update"));
    assert.equal(allowsMcpTool("credential-admin", tool), true);
  }
});

test("webhook_add validates input, encrypts secrets, and webhook_list never leaks URL or secret", async context => {
  const kv = new MemoryKv();
  const env = globalThis as typeof globalThis & {
    __env__?: Record<string, unknown>;
    createError?: (options: { status: number; message: string }) => Error;
  };
  const oldEnv = env.__env__;
  const oldCreateError = env.createError;
  const oldSecret = process.env.NUXT_STORAGE_SECRET;
  setKvOverride(kv);
  env.__env__ = { BLOB: new MemoryFolderBucket() };
  env.createError = options => Object.assign(new Error(options.message), { statusCode: options.status });
  process.env.NUXT_STORAGE_SECRET = fakeSecret;
  context.after(() => {
    setKvOverride(null);
    env.__env__ = oldEnv;
    env.createError = oldCreateError;
    if (oldSecret === undefined) delete process.env.NUXT_STORAGE_SECRET;
    else process.env.NUXT_STORAGE_SECRET = oldSecret;
  });

  const ctx: ToolContext = {
    user: { id: "owner", name: "Owner", schemaVersion: 1, createdAt: 1, updatedAt: 1 },
    bucket: { id: "b1", name: "files", userId: "owner", size: 0, count: 0, schemaVersion: 1, createdAt: 1, updatedAt: 1 },
    origin: "https://folder.example",
  };
  const call = (name: string, args: Record<string, unknown> = {}) =>
    dispatchRpc(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      (tool, input) => operations[tool](ctx, input),
      PROTOCOL_VERSIONS[0],
    );

  // Schema-level rejections: invalid events, empty events, invalid payloadFormat, missing required fields
  for (const bad of [
    { name: "Hook", url: "https://8.8.8.8/hook", enabled: true, events: [], payloadFormat: "event" },
    { name: "Hook", url: "https://8.8.8.8/hook", enabled: true, events: ["invalid.event"], payloadFormat: "event" },
    { name: "Hook", url: "https://8.8.8.8/hook", enabled: true, events: ["sync.completed"], payloadFormat: "xml" },
    { name: "Hook", url: "https://8.8.8.8/hook", enabled: true, events: ["sync.completed"] },
  ]) {
    assert.equal(errorCode(await call("webhook_add", bad)), -32602);
  }

  // Store-level URL validation rejections: non-HTTPS and private/loopback URLs
  for (const [badUrl, expectedMessage] of [
    ["http://8.8.8.8/hook", "Use a public HTTPS webhook URL: Endpoint must use https"],
    ["https://127.0.0.1/hook", "Use a public HTTPS webhook URL: Endpoint resolves to a private or metadata address: 127.0.0.1"],
    ["not-a-url", "Use a public HTTPS webhook URL: Invalid endpoint URL"],
  ] as const) {
    const res = rpcResult(await call("webhook_add", {
      name: "Bad", url: badUrl, enabled: true, events: ["sync.completed"], payloadFormat: "event",
    })) as { isError?: boolean; structuredContent?: { message?: string } };
    assert.equal(res.isError, true);
    assert.equal(res.structuredContent?.message, expectedMessage);
  }

  // Valid creation: encrypted at rest, safe view returned
  const secretUrl = "https://8.8.8.8/hooks/secret-token-path";
  const signingSecret = "top-secret-hmac-key";
  const addRes = rpcResult(await call("webhook_add", {
    name: "Ops Hook",
    url: secretUrl,
    enabled: true,
    events: ["sync.completed", "sync.failed"],
    payloadFormat: "title-body",
    titleTemplate: "{{taskName}}",
    bodyTemplate: "{{status}}",
    secret: signingSecret,
  })) as { isError?: boolean; structuredContent: Record<string, unknown> };
  assert.equal(addRes.isError, undefined);
  const created = addRes.structuredContent;
  assert.deepEqual(Object.keys(created).sort(), [
    "autoDisabled", "enabled", "events", "id", "lastDelivery", "name", "payloadFormat",
  ]);
  assert.equal(created.name, "Ops Hook");
  assert.equal(created.enabled, true);
  assert.deepEqual(created.events, ["sync.completed", "sync.failed"]);
  assert.equal(created.payloadFormat, "title-body");
  assert.equal(created.autoDisabled, false);
  assert.equal(created.lastDelivery, null);
  assert.doesNotMatch(JSON.stringify(addRes), /secret-token-path|top-secret-hmac-key|8\.8\.8\.8|endpoint|signingSecret/);

  // Stored record is encrypted in KV
  const stored = await readWebhooks();
  assert.equal(stored.webhooks.length, 1);
  assert.doesNotMatch(JSON.stringify(stored), /secret-token-path|top-secret-hmac-key|8\.8\.8\.8/);
  assert.equal(await decryptSecret(stored.webhooks[0]!.endpoint, fakeSecret), secretUrl);
  assert.equal(await decryptSecret(stored.webhooks[0]!.signingSecret!, fakeSecret), signingSecret);

  // webhook_list returns safe view without URL or secret
  const listRes = rpcResult(await call("webhook_list")) as {
    isError?: boolean;
    structuredContent: { items: Array<Record<string, unknown>>; nextOffset: number | null };
  };
  assert.equal(listRes.isError, undefined);
  assert.equal(listRes.structuredContent.nextOffset, null);
  assert.equal(listRes.structuredContent.items.length, 1);
  assert.deepEqual(listRes.structuredContent.items[0], created);
  assert.doesNotMatch(JSON.stringify(listRes), /secret-token-path|top-secret-hmac-key|8\.8\.8\.8|endpoint|signingSecret/);
});

test("webhook_test sends once without retries and never increments failure streak or autoDisabled", async context => {
  const kv = new MemoryKv();
  const env = globalThis as typeof globalThis & {
    __env__?: Record<string, unknown>;
    createError?: (options: { status: number; message: string }) => Error;
  };
  const oldEnv = env.__env__;
  const oldCreateError = env.createError;
  const oldSecret = process.env.NUXT_STORAGE_SECRET;
  setKvOverride(kv);
  env.__env__ = { BLOB: new MemoryFolderBucket() };
  env.createError = options => Object.assign(new Error(options.message), { statusCode: options.status });
  process.env.NUXT_STORAGE_SECRET = fakeSecret;
  context.after(() => {
    setKvOverride(null);
    env.__env__ = oldEnv;
    env.createError = oldCreateError;
    if (oldSecret === undefined) delete process.env.NUXT_STORAGE_SECRET;
    else process.env.NUXT_STORAGE_SECRET = oldSecret;
  });

  const ctx: ToolContext = {
    user: { id: "owner", name: "Owner", schemaVersion: 1, createdAt: 1, updatedAt: 1 },
    bucket: { id: "b1", name: "files", userId: "owner", size: 0, count: 0, schemaVersion: 1, createdAt: 1, updatedAt: 1 },
    origin: "https://folder.example",
  };
  const created = await operations.webhook_add(ctx, {
    name: "Test Target",
    url: "https://8.8.8.8/test-hook",
    enabled: true,
    events: ["sync.completed"],
    payloadFormat: "event",
  }) as { id: string };

  let fetchCount = 0;
  let statusCode = 503;
  context.mock.method(globalThis, "fetch", async (_url: string | URL | Request, init?: RequestInit) => {
    fetchCount++;
    assert.equal(JSON.parse(String(init?.body)).event, "webhook.test");
    return new Response(null, { status: statusCode });
  });

  // Failing test sends exactly once (no retries) and does not affect failure streak or autoDisabled
  for (let i = 1; i <= FAILURE_THRESHOLD + 1; i++) {
    const result = await operations.webhook_test(ctx, { id: created.id }) as { ok: boolean; httpStatus: number | null; time: string };
    assert.equal(result.ok, false);
    assert.equal(result.httpStatus, 503);
    assert.equal(typeof result.time, "string");
    assert.equal(fetchCount, i);
  }

  const storedHook = (await readWebhooks()).webhooks[0]!;
  const state = await deliveryState(storedHook);
  assert.equal(state?.failures, 0);
  assert.equal(state?.lastDelivery.ok, false);
  assert.equal(state?.lastDelivery.httpStatus, 503);

  const listed = await operations.webhook_list(ctx, {}) as { items: Array<{ autoDisabled: boolean; lastDelivery: { ok: boolean; httpStatus: number | null } | null }> };
  assert.equal(listed.items[0]!.autoDisabled, false);
  assert.equal(listed.items[0]!.lastDelivery?.httpStatus, 503);

  // Successful test sends once and returns ok: true
  statusCode = 204;
  const okResult = await operations.webhook_test(ctx, { id: created.id }) as { ok: boolean; httpStatus: number | null };
  assert.equal(okResult.ok, true);
  assert.equal(okResult.httpStatus, 204);
  assert.equal(fetchCount, FAILURE_THRESHOLD + 2);

  // Missing webhook ID returns clean MCP tool error
  const missing = rpcResult(await dispatchRpc(
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "webhook_test", arguments: { id: "nonexistent" } } }),
    (tool, input) => operations[tool](ctx, input),
    PROTOCOL_VERSIONS[0],
  )) as { isError?: boolean; structuredContent?: { message?: string } };
  assert.equal(missing.isError, true);
  assert.equal(missing.structuredContent?.message, "Webhook not found");
});
