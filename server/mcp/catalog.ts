import { MAX_WEBHOOK_TEMPLATE_LENGTH, WEBHOOK_EVENTS, WEBHOOK_PAYLOAD_FORMATS } from "../../shared/webhooks";

type Schema = {
  type: "object" | "string" | "integer" | "boolean" | "array";
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: false;
  items?: Schema;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  minProperties?: number;
  maxProperties?: number;
  minimum?: number;
  maximum?: number;
  enum?: string[];
  const?: true;
  pattern?: string;
  oneOf?: Schema[];
};

const object = (properties: Record<string, Schema> = {}, required: string[] = []): Schema =>
  ({ type: "object", properties, required, additionalProperties: false });
const text = (description: string, maxLength = 256, minLength = 1): Schema =>
  ({ type: "string", description, minLength, maxLength });
const integer = (description: string, minimum: number, maximum: number): Schema =>
  ({ type: "integer", description, minimum, maximum });
const bool = (description: string): Schema => ({ type: "boolean", description });
const choice = (description: string, ...values: string[]): Schema =>
  ({ type: "string", description, enum: values });
const strings = (description: string, maxItems: number): Schema =>
  ({ type: "array", description, items: text("Entry", 1024), maxItems });

const id = text("Identifier returned by a listing tool");
const name = text("Single file or folder name", 255);
const path = text("Relative path, empty for root", 1024, 0);
const mount = text("External mount name from storage_list");
const storageId = text("Storage ID from storage_list; primary selects system storage");
const parentId = text("System folder ID, or root");
const paging = {
  offset: integer("Zero-based offset, default 0", 0, Number.MAX_SAFE_INTEGER),
  limit: integer("Maximum results, default 50", 1, 100),
};
const confirm = { type: "boolean", const: true, description: "Explicit confirmation of this operation" } as const;
const enabled = bool("Whether this entry is enabled");
const deletePolicy = choice("Handling of source deletions", "keep", "trash", "mirror");
const conflict = choice("Handling of existing destination files", "newer", "overwrite", "skip");
const modes = ["incremental", "full"];
const jobSchedule: Schema = {
  type: "object",
  oneOf: [
    object({ kind: choice("Manual only", "manual") }, ["kind"]),
    object({ kind: choice("Fixed interval", "interval"), everyMinutes: integer("Minutes between runs", 1, 10080) },
      ["kind", "everyMinutes"]),
    object({ kind: choice("Cron schedule", "cron"), expr: text("Five-field cron expression", 80), tz: text("IANA time zone, default UTC", 80) },
      ["kind", "expr"]),
  ],
};
const job = {
  name: text("Job display name"),
  enabled,
  sourceStorageId: storageId,
  sourcePrefix: path,
  sourceFolders: strings("Selected folders inside the source prefix", 50),
  targetStorageId: storageId,
  targetPrefix: path,
  mode: choice("Sync or transfer mode", ...modes, "transfer"),
  deletePolicy,
  conflict,
  includes: strings("Included glob patterns", 100),
  excludes: strings("Excluded glob patterns", 100),
  schedule: jobSchedule,
  eventTrigger: bool("Run in response to source events"),
  retries: integer("Retry attempts", 0, 10),
  mirrorDeletes: bool("Allow propagation of deletions"),
  deleteThreshold: integer("Maximum permitted deletions during a run", 0, Number.MAX_SAFE_INTEGER),
  deleteSource: bool("Delete source objects after verified transfer"),
  weeklyFullVerify: bool("Run weekly full verification"),
};

const syncDefaults = {
  mode: choice("Default sync mode", ...modes),
  deletePolicy,
  conflict,
  excludes: text("Comma-separated exclusion globs", 500, 0),
  scheduleKind: choice("Default schedule", "manual", "interval", "cron"),
  everyMinutes: integer("Minutes between runs", 1, 10080),
  cronExpr: text("Five-field cron expression", 80),
  tz: text("IANA time zone", 80, 0),
};

const autoclean = {
  logsEnabled: bool("Automatically remove old activity and run records"),
  logKeepCount: integer("Number of eligible records to keep per kind", 10, 100000),
  logKeepDays: integer("Maximum age of eligible records in days", 1, 3650),
  trashEnabled: bool("Automatically purge old trash"),
  trashDays: integer("Maximum trash age in days", 1, 3650),
};

function tool<N extends string>(name: N, description: string, inputSchema: Schema, readOnly = false) {
  return { name, description, inputSchema, annotations: { readOnlyHint: readOnly } };
}

export const tools = [
  tool("file_list", "List a system folder by folderId or path, or list a mount by mount/storageId and path. Mounts use cursor pagination with up to 200 entries; system folders use offset and limit.",
    object({ folderId: parentId, path, mount, storageId, cursor: text("Next mount cursor", 4096), ...paging }), true),
  tool("file_search", "Search system storage for live files and folders by name.", object({ query: text("Name substring"), limit: paging.limit }, ["query"]), true),
  tool("file_stat", "Get a live system file or folder by ID.", object({ id }, ["id"]), true),
  tool("file_mkdir", "Create a relative folder path in system storage or on a writable mount.", object({ path: { ...path, minLength: 1 }, mount }, ["path"])),
  tool("file_rename", "Rename a live system file or folder.", object({ id, name }, ["id", "name"])),
  tool("file_move", "Move a system file or folder to another system folder.", object({ id, parentId, name }, ["id", "parentId"])),
  tool("file_copy", "Copy a system file or folder recursively beside the original under a new name.", object({ id, name }, ["id", "name"])),
  tool("file_delete", "Move a system file or folder to the recycle bin.", object({ id }, ["id"])),
  tool("file_restore", "Restore an item from the system recycle bin.", object({ id }, ["id"])),
  tool("file_trash_list", "List the contents of the system recycle bin.", object(paging), true),
  tool("file_download", "Return a browser-session download URL for a system file and, when available, UTF-8 text up to 64 KiB.", object({ id }, ["id"]), true),
  tool("file_upload", "Create a new system file from up to 1 MiB of standard padded base64 data. Use the web app or WebDAV for larger files.", object({
    path: { ...path, minLength: 1 },
    base64: { ...text("Padded base64 file bytes", 1398104, 0), pattern: "^[A-Za-z0-9+/]*={0,2}$" },
  }, ["path", "base64"])),
  tool("storage_list", "List storage status and available quota or usage figures.", object(paging), true),
  tool("storage_get", "Get storage metadata and quota by ID.", object({ id }, ["id"]), true),
  tool("storage_test", "Test a configured storage connection and record its status.", object({ id }, ["id"])),
  tool("storage_enable", "Enable an external storage.", object({ id }, ["id"])),
  tool("storage_disable", "Disable an external storage.", object({ id }, ["id"])),
  tool("sync_list", "List configured sync and transfer jobs.", object(paging), true),
  tool("sync_get", "Get a job's configuration by ID.", object({ id }, ["id"]), true),
  tool("sync_create", "Create a sync or transfer job. Deletion settings can remove files on future runs.", object(job, ["targetStorageId"])),
  tool("sync_update", "Patch a job. Pass only enabled to enable or disable it. Deletion settings can remove files on future runs.",
    { ...object({ id, ...job }, ["id"]), minProperties: 2 }),
  tool("sync_run", "Start a manual run using the job's configured behavior, including any enabled deletion policy.", object({ id, retry: bool("Retry failed paths") }, ["id"])),
  tool("sync_history", "List recent run summaries for a job.", object({ id, limit: paging.limit }, ["id"]), true),
  tool("sync_record_delete", "Permanently remove one finished sync or transfer run record. Requires confirm: true.", object({ id, confirm }, ["id", "confirm"])),
  tool("webdav_status", "Show WebDAV endpoint, display username, and whether a password is enabled.", object(), true),
  tool("webdav_password_list", "List WebDAV password metadata and last use, without password values.", object(paging), true),
  tool("webdav_password_add", "Generate or set a WebDAV password. The new password is returned once through MCP.", object({
    note: text("Password label", 120), password: text("Optional custom password", 256),
  }, ["note"])),
  tool("webdav_password_enable", "Enable a WebDAV password by ID.", object({ id }, ["id"])),
  tool("webdav_password_disable", "Disable a WebDAV password by ID.", object({ id }, ["id"])),
  tool("webdav_password_delete", "Permanently remove a WebDAV password. Requires confirm: true.", object({ id, confirm }, ["id", "confirm"])),
  tool("settings_get", "Read general, sync, cleanup, retention and index settings.", object(), true),
  tool("settings_update", "Patch one settings group at a time. Automatic cleanup can permanently remove old trash and records.", {
    ...object({
      locale: choice("Owner language", "en", "zh-CN"),
      syncDefaults: { ...object(syncDefaults), minProperties: 1 },
      autoclean: { ...object(autoclean), minProperties: 1 },
    }),
    minProperties: 1, maxProperties: 1,
  }),
  tool("index_status", "Get the current system file index status.", object(), true),
  tool("index_update", "Reconcile the system file index with storage.", object()),
  tool("index_rebuild", "Rebuild the system index from R2 and repair stale entries. Requires confirm: true.", object({ confirm }, ["confirm"])),
  tool("webhook_list", "List configured webhooks and their delivery status without URLs or secrets.", object(paging), true),
  tool("webhook_add", "Create a webhook notification endpoint. URLs must be public HTTPS and are stored encrypted.", object({
    name: text("Webhook display name", 120),
    url: text("Public HTTPS webhook URL", 2048),
    enabled,
    events: {
      type: "array",
      description: "Subscribed notification events",
      items: choice("Notification event", ...WEBHOOK_EVENTS),
      minItems: 1,
      maxItems: WEBHOOK_EVENTS.length,
    },
    payloadFormat: choice("Webhook payload format", ...WEBHOOK_PAYLOAD_FORMATS),
    titleTemplate: text("Optional title template for title-body format", MAX_WEBHOOK_TEMPLATE_LENGTH, 0),
    bodyTemplate: text("Optional body template for title-body format", MAX_WEBHOOK_TEMPLATE_LENGTH, 0),
    secret: text("Optional HMAC-SHA-256 signing secret", 512, 0),
  }, ["name", "url", "enabled", "events", "payloadFormat"])),
  tool("webhook_test", "Send a single test notification to a configured webhook without retries or auto-disable.", object({ id }, ["id"])),
] as const;

export type ToolName = typeof tools[number]["name"];
export const toolByName = new Map<string, typeof tools[number]>(tools.map(tool => [tool.name, tool]));

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function valid(schema: Schema, value: unknown): boolean {
  if (schema.oneOf) return schema.oneOf.filter(branch => valid(branch, value)).length === 1;
  switch (schema.type) {
    case "object":
      return isObject(value) && Object.keys(value).length >= (schema.minProperties ?? 0) &&
        Object.keys(value).length <= (schema.maxProperties ?? Infinity) &&
        (schema.required ?? []).every(key => Object.hasOwn(value, key)) &&
        Object.entries(value).every(([key, item]) => Object.hasOwn(schema.properties ?? {}, key)
          ? valid(schema.properties![key]!, item) : schema.additionalProperties !== false);
    case "string":
      return typeof value === "string" && value.length >= (schema.minLength ?? 0) &&
        value.length <= (schema.maxLength ?? Infinity) && (!schema.enum || schema.enum.includes(value)) &&
        (!schema.pattern || new RegExp(schema.pattern).test(value));
    case "boolean":
      return typeof value === "boolean" && (schema.const === undefined || value === schema.const);
    case "integer":
      return typeof value === "number" && Number.isSafeInteger(value) &&
        value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
    case "array":
      return Array.isArray(value) && value.length >= (schema.minItems ?? 0) &&
        value.length <= (schema.maxItems ?? Infinity) && value.every(item => valid(schema.items!, item));
  }
}
