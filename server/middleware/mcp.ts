import { ToolError } from "../mcp/result";
import { backgroundTask } from "../utils/background";
import { getRequestWebStream } from "h3";
import { allowsMcpTool, findMcpKey, mcpPermission, MCP_KEY_PATTERN } from "../mcp/keys";
import { operations } from "../mcp/operations";
import { dispatchRpc, PROTOCOL_VERSIONS, rpcError } from "../mcp/protocol";
import { bucketRepository } from "../repositories/bucket";
import { userRepository } from "../repositories/user";
import { getJson } from "../storage/kv";
import { keys } from "../storage/keys";
import { clientIp, getAuthFailureState, recordAuthFailure, authRetryAfter } from "../utils/rate-limit";

const MAX_REQUEST_BYTES = 1536 * 1024;

async function readRpcBody(event: Parameters<typeof getRequestWebStream>[0]) {
  if (Number(getHeader(event, "content-length")) > MAX_REQUEST_BYTES) return null;
  const reader = getRequestWebStream(event)?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return chunks.join("") + decoder.decode();
      size += value.byteLength;
      if (size > MAX_REQUEST_BYTES) return null;
      chunks.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    if (size > MAX_REQUEST_BYTES) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export default defineEventHandler(async event => {
  const requestUrl = getRequestURL(event);
  // Handle MCP before Nitro can fall through to the SPA renderer.
  if (requestUrl.pathname !== "/mcp" && requestUrl.pathname !== "/mcp/") return;

  setResponseHeader(event, "Cache-Control", "no-store");
  const error = (status: number, code: number, message: string) => {
    setResponseStatus(event, status);
    return rpcError(null, code, message);
  };

  const { origin } = requestUrl;
  const suppliedOrigin = getHeader(event, "origin");
  if (suppliedOrigin !== undefined && suppliedOrigin !== origin) {
    return error(403, -32000, "Origin is forbidden");
  }
  if (event.method !== "POST") {
    setResponseHeader(event, "Allow", "POST");
    return error(405, -32000, "Method not allowed");
  }

  // Reject requests from a throttled source before loading the credential store.
  // This uses the same fixed window as the web and WebDAV login handlers.
  const ip = clientIp(event);
  const authorization = getHeader(event, "authorization");
  const credential = authorization === undefined
    ? getHeader(event, "x-api-key")
    : /^Bearer ([^ ]+)$/i.exec(authorization)?.[1];
  const unauthorized = () => {
    setResponseHeader(event, "WWW-Authenticate", "Bearer");
    return error(401, -32001, "Unauthorized");
  };
  if (!credential) return unauthorized();

  const throttled = (start: number) => {
    setResponseHeader(event, "Retry-After", authRetryAfter(start));
    return error(429, -32001, "Too many attempts");
  };

  let user;
  let permission;
  try {
    const failure = await getAuthFailureState("mcp", ip);
    if (failure.limited) return throttled(failure.start);
    const ownerId = MCP_KEY_PATTERN.test(credential) ? (await getJson<string>(keys.owner())) || "owner" : null;
    user = ownerId ? await userRepository.getMcpUser(ownerId) : null;
    const key = user && findMcpKey(user.mcpKeys ?? [], credential);
    if (!user || !key) {
      const next = await recordAuthFailure("mcp", ip);
      if (next.limited) return throttled(next.start);
      return unauthorized();
    }
    permission = mcpPermission(key);
  } catch {
    return error(503, -32000, "Authentication service unavailable");
  }

  const version = getHeader(event, "mcp-protocol-version") ?? "2025-03-26";
  if (!PROTOCOL_VERSIONS.some(supported => supported === version)) {
    return error(400, -32600, "Unsupported MCP protocol version");
  }

  let raw: string | null;
  try {
    raw = await readRpcBody(event);
  } catch {
    return error(400, -32700, "Parse error");
  }
  if (raw === null) return error(413, -32600, "Request body is too large");

  const response = await dispatchRpc(raw, async (name, args) => {
    if (!allowsMcpTool(permission, name)) throw new ToolError("MCP key does not have permission for this tool");
    const bucket = await bucketRepository.getByUser(user.id);
    if (!bucket) throw createError({ status: 503, message: "Owner storage is unavailable" });
    const current = name.startsWith("webdav_") ? await userRepository.getDavUser(user.id) : user;
    if (!current) throw new ToolError("Owner account not found");
    return operations[name]({ user: current, bucket, origin, schedule: backgroundTask(event) }, args);
  }, version);

  if (response === null) {
    setResponseStatus(event, 202);
    return "";
  }
  if ("error" in response && (response.error.code === -32700 || response.error.code === -32600)) {
    setResponseStatus(event, 400);
  }
  return response;
});
