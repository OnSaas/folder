import { isObject, toolByName, tools, valid } from "./catalog";
import { InputError, ToolError } from "./result";

export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const LATEST = PROTOCOL_VERSIONS[0];

type Id = string | number | null;
type Execute = (name: typeof tools[number]["name"], args: Record<string, unknown>) => unknown;

export function rpcError(id: Id, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

// Driver errors can contain URLs, headers, credentials, or raw provider output.
// Only known local validation messages can cross the MCP boundary.
const safeReasons = new Set([
  "File not found", "Folder not found", "Storage not found", "Mount not found",
  "Mount is read-only", "Driver cannot list", "Invalid path", "Invalid mount path",
  "A file already exists at the target path", "The name .folder is reserved at the system root",
  "Job not found", "Run not found", "Running or queued transfers cannot be deleted",
  "Target storage is required", "Source and target storage must differ",
  "Source storage not found", "Target storage not found", "Source storage is disabled",
  "Target storage is disabled", "Invalid cron expression", "Mirror deletion requires mirrorDeletes=true",
  "Choose a valid relative folder path", "Choose folders again after changing the source storage",
  "Selected folders must be inside the source path",
  "Choose distinct folders without selecting both a folder and its subfolder",
  "System R2 binding is unavailable", "Transfer records are unavailable",
  "Wait for the current run to finish", "Invalid stored folder selection", "不能同步内部路径",
  "Owner storage is unavailable",
  "已阻止：同步任务形成环路",
  "Webhook not found", "Webhook limit reached", "Invalid webhook settings",
  "Use a public HTTPS webhook URL",
]);

function errorMessage(error: unknown) {
  if (error instanceof ToolError) return error.message;
  const message = error instanceof Error ? error.message : "";
  if (safeReasons.has(message)) return message;
  if (/^Target directory overlaps job [0-9A-HJKMNP-TV-Z]{26}$/.test(message)) return message;
  if (/^Use a public HTTPS webhook URL: [^\s/?#@]+(?: [^\s/?#@]+)*$/.test(message)) return message;

  const status = (error as { statusCode?: number } | null)?.statusCode;
  switch (status) {
    case 400: return "The operation failed validation";
    case 403: return "The operation is forbidden";
    case 404: return "The requested item was not found";
    case 409: return "The operation conflicts with the current state";
    case 503: return "A required service is unavailable";
    default: return "The operation failed";
  }
}

function result(value: unknown, version: string, isError = false) {
  const data = isObject(value) ? value : { value };
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    ...(version === LATEST ? { structuredContent: data } : {}),
    ...(isError ? { isError: true } : {}),
  };
}

export async function dispatchRpc(raw: string, execute: Execute, version: string = "2025-03-26") {
  let request: unknown;
  try {
    request = JSON.parse(raw);
  } catch {
    return rpcError(null, -32700, "Parse error");
  }

  if (!isObject(request) || request.jsonrpc !== "2.0" || typeof request.method !== "string" ||
      ("id" in request && !(typeof request.id === "string" || Number.isFinite(request.id) || request.id === null))) {
    return rpcError(null, -32600, "Invalid Request");
  }
  // Notifications cannot cause mutations. There are no server-initiated requests.
  if (!Object.hasOwn(request, "id")) return null;

  const id = request.id as Id;
  const { method, params } = request;
  const invalid = (message = "Invalid params") => rpcError(id, -32602, message);
  const success = <T>(data: T) => ({ jsonrpc: "2.0", id, result: data });
  if (params !== undefined && !isObject(params)) return invalid();

  switch (method) {
    case "initialize": {
      const proposed = params?.protocolVersion;
      if (typeof proposed !== "string" || !proposed) return invalid("protocolVersion is required");
      return success({
        protocolVersion: PROTOCOL_VERSIONS.find(candidate => candidate === proposed) ?? LATEST,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "Folder", version: "1.0.0" },
      });
    }
    case "ping":
      return success({});
    case "tools/list":
      if (params?.cursor !== undefined) return invalid("This list has no continuation cursor");
      return success({ tools });
    case "tools/call": {
      const tool = typeof params?.name === "string" ? toolByName.get(params.name) : undefined;
      if (!tool) return invalid("Unknown tool");
      const args = params?.arguments === undefined ? {} : params.arguments;
      if (!isObject(args) || !valid(tool.inputSchema, args)) return invalid("Arguments do not match the tool schema");
      try {
        return success(result(await execute(tool.name, args), version));
      } catch (error) {
        if (error instanceof InputError) return invalid(error.message);
        return success(result({ message: errorMessage(error) }, version, true));
      }
    }
    default:
      return rpcError(id, -32601, "Method not found");
  }
}
