import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldProtectApi } from "../utils/api-guard";
import { decryptSecret } from "../utils/storage-secret";
import { acceptsMcpKey, createMcpKey, MCP_KEY_PATTERN } from "./keys";
import { dispatchRpc, PROTOCOL_VERSIONS } from "./protocol";
import { ToolError } from "./result";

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
  assert.equal(list.length, 35);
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
