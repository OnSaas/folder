export const SCHEMA_VERSION = 1 as const;

export type LocaleCode = "en" | "zh-CN";

export type DavCredential = {
  id: string;
  note: string;
  createdAt: number;
  enabled: boolean;
  hash?: string;
  encryptedPassword?: string;
};

export type McpPermission = "file-read" | "file-write" | "credential-admin";

export type McpKey = {
  id: string;
  note: string;
  createdAt: number;
  enabled: boolean;
  encryptedKey: string;
  verifier: string;
  verifierKeyId?: string;
  permission?: McpPermission;
};

export type UserRecord = {
  schemaVersion: typeof SCHEMA_VERSION;
  id: string;
  name: string;
  locale?: LocaleCode | null;
  // Retained for user records written before DAV display names moved to settings.
  davUsername?: string | null;
  davCredentials?: DavCredential[];
  mcpKeys?: McpKey[];
  davPassword?: string | null;
  davPasswordHash?: string | null;
  createdAt: number;
  updatedAt: number;
};

export type BucketRecord = {
  schemaVersion: typeof SCHEMA_VERSION;
  id: string;
  name: string;
  userId: string;
  size: number;
  count: number;
  createdAt: number;
  updatedAt: number;
};

export type FileRecord = {
  schemaVersion: typeof SCHEMA_VERSION;
  id: string;
  name: string;
  contentType: string;
  type: string;
  size: number;
  path: string;
  metadata?: unknown;
  preview?: string | null;
  dimensions?: string | null;
  count: number;
  parentId: string;
  bucketName: string;
  userId: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
  storageId?: string | null;
  etag?: string;
  bodyMissing?: boolean;
  recoveredFromBody?: boolean;
  trashBatchId?: string | null;
  trashState?: "purging" | "restoring" | null;
  trashEtag?: string;
  trashVersion?: string;
  trashKey?: string | null;
  trashReason?: "retention" | null;
};

export type StorageStatus = "ok" | "error" | "unknown";

export type StorageRecord = {
  schemaVersion: typeof SCHEMA_VERSION;
  id: string;
  name: string;
  type: "r2" | "s3" | "webdav" | "onedrive" | "gdrive" | "openlist";
  mountPath: string;
  readOnly: boolean;
  enabled: boolean;
  showInSidebar?: boolean;
  config: Record<string, unknown>;
  secret: string | null;
  status: StorageStatus;
  lastCheckedAt?: number;
  usedBytes?: number;
  totalBytes?: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
};

export type SyncSchedule =
  | { kind: "manual" }
  | { kind: "interval"; everyMinutes: number }
  | { kind: "cron"; expr: string; tz: string };

export type SyncMode = "incremental" | "full" | "transfer";

export type SyncJob = {
  schemaVersion: typeof SCHEMA_VERSION;
  id: string;
  name: string;
  enabled: boolean;
  sourceStorageId?: string;
  sourcePrefix: string;
  /** Storage-root-relative folders. Empty or absent uses the existing source path. */
  sourceFolders?: string[];
  targetStorageId: string;
  targetPrefix: string;
  mode: SyncMode;
  deletePolicy: "keep" | "trash" | "mirror";
  conflict: "overwrite" | "skip" | "newer";
  includes?: string[];
  excludes: string[];
  schedule: SyncSchedule;
  eventTrigger?: boolean;
  retries?: number;
  mirrorDeletes?: boolean;
  deleteThreshold?: number;
  deleteSource?: boolean;
  weeklyFullVerify?: boolean;
  deletedAt?: number | null;
  pausedReason?: string | null;
  lastRunAt?: number;
  lastSuccessStartedAt?: number;
  nextRunAt?: number;
  failedPaths: string[];
  createdAt: number;
  updatedAt: number;
};

export type SyncStopRequest = "pause" | "cancel";

export type SyncRunPhase = "scan" | "transfer" | "cleanup" | "done";

export type SyncRun = {
  schemaVersion: typeof SCHEMA_VERSION;
  id: string;
  jobId: string;
  trigger: "schedule" | "manual" | "event" | "immediate";
  mode: SyncMode | "copy" | "move";
  status: "queued" | "running" | "success" | "partial" | "blocked" | "failed" | "cancelled" | "paused";
  phase?: SyncRunPhase;
  stopRequested?: SyncStopRequest;
  currentPath?: string;
  version?: number;
  startedAt: number;
  finishedAt?: number;
  leaseUntil?: number;
  cursor?: string;
  stats: {
    scanned: number;
    copied: number;
    skipped: number;
    deleted: number;
    failed: number;
    bytes: number;
    totalFiles?: number;
    totalBytes?: number;
  };
  errors: { path: string; message: string }[];
};

export type TransferItemStatus = "pending" | "done" | "skipped" | "failed";

export type TransferItem = {
  id: string;
  runId: string;
  jobId: string;
  sourcePath: string;
  targetPath: string;
  op: "put" | "delete";
  status: TransferItemStatus;
  size: number;
  sourceVersion: string;
  targetVersion?: string | null;
  attempts: number;
  nextAttemptAt?: number | null;
  error?: string | null;
  createdAt: number;
  updatedAt: number;
};

export type SyncSnapshot = {
  jobId: string;
  sourcePath: string;
  targetPath: string;
  version: string;
  targetVersion?: string;
  size: number;
  syncedAt: number;
};

export type KvStore = {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown, opts?: { ttl?: number }): Promise<void>;
  del(key: string): Promise<void>;
  keys?(prefix?: string): Promise<string[]>;
};
