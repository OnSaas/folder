// Both the count and the age apply. An eligible record stays only when it is
// among the newest kept entries and it is still inside the day window.

export const AUTOCLEAN_COUNT_MIN = 10;
export const AUTOCLEAN_COUNT_MAX = 100_000;
export const AUTOCLEAN_DAYS_MIN = 1;
export const AUTOCLEAN_DAYS_MAX = 3_650;
export const AUTOCLEAN_LOG_BATCH = 1_000;
export const AUTOCLEAN_TRASH_BATCH = 50;
export const AUTOCLEAN_THROTTLE_MS = 6 * 60 * 60 * 1000;
export const AUTOCLEAN_DAY_MS = 86_400_000;

export const DEFAULT_LOG_KEEP_COUNT = 1_000;
export const DEFAULT_LOG_KEEP_DAYS = 90;
export const DEFAULT_TRASH_DAYS = 30;

export const LOG_KINDS = ["sync-runs", "dead-letters", "transfer-items", "file-events", "write-log", "event-outbox"] as const;
export type LogKind = (typeof LOG_KINDS)[number];

export type AutocleanSettings = {
  logsEnabled: boolean;
  logKeepCount: number;
  logKeepDays: number;
  trashEnabled: boolean;
  trashDays: number;
};

export const DEFAULT_AUTOCLEAN_SETTINGS: AutocleanSettings = {
  logsEnabled: false,
  logKeepCount: DEFAULT_LOG_KEEP_COUNT,
  logKeepDays: DEFAULT_LOG_KEEP_DAYS,
  trashEnabled: false,
  trashDays: DEFAULT_TRASH_DAYS,
};

export type LogOutcome = "success" | "failed" | "active";

export type LogRecord = {
  id: string;
  at: number;
  outcome: LogOutcome;
};

export type TrashCandidate = {
  trashBatchId?: string | null;
  id: string;
  name: string;
  path: string;
  parentId: string;
  type: string;
  size: number;
  deletedAt: number;
};

export type TrashPreviewItem = {
  id: string;
  name: string;
  deletedAt: number;
  size: number;
  files: number;
};

export type TrashPreview = {
  count: number;
  files: number;
  bytes: number;
  items: TrashPreviewItem[];
};

function wholeNumber(value: unknown, min: number, max: number) {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

// Rejects anything that is not the exact settings shape. Out of range,
// fractional, and string numbers are refused rather than clamped.
export function parseAutocleanSettings(body: unknown): AutocleanSettings | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const raw = body as Record<string, unknown>;
  if (typeof raw.logsEnabled !== "boolean" || typeof raw.trashEnabled !== "boolean") return null;
  const logKeepCount = wholeNumber(raw.logKeepCount, AUTOCLEAN_COUNT_MIN, AUTOCLEAN_COUNT_MAX);
  const logKeepDays = wholeNumber(raw.logKeepDays, AUTOCLEAN_DAYS_MIN, AUTOCLEAN_DAYS_MAX);
  const trashDays = wholeNumber(raw.trashDays, AUTOCLEAN_DAYS_MIN, AUTOCLEAN_DAYS_MAX);
  if (logKeepCount == null || logKeepDays == null || trashDays == null) return null;
  return { logsEnabled: raw.logsEnabled, logKeepCount, logKeepDays, trashEnabled: raw.trashEnabled, trashDays };
}

// A missing or corrupt record stays off. It must not fall open.
export function resolveAutocleanSettings(stored: unknown): AutocleanSettings {
  return parseAutocleanSettings(stored) ?? { ...DEFAULT_AUTOCLEAN_SETTINGS };
}

export function ageCutoff(now: number, days: number) {
  return now - days * AUTOCLEAN_DAY_MS;
}

export function shouldThrottle(lastRunAt: number | null | undefined, now: number) {
  return typeof lastRunAt === "number" && now - lastRunAt < AUTOCLEAN_THROTTLE_MS;
}

function byOldest(a: { id: string; at: number }, b: { id: string; at: number }) {
  return a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

// `at` equal to the cutoff is still inside the window. Only older rows go.
export function pickExcess(rows: readonly { id: string; at: number }[], keepCount: number, cutoff: number, batch: number) {
  const newestFirst = [...rows].sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const kept = new Set(
    newestFirst.slice(0, Math.max(0, keepCount)).filter((row) => row.at >= cutoff).map((row) => row.id),
  );
  const excess = rows.filter((row) => !kept.has(row.id)).sort(byOldest);
  if (!Number.isFinite(batch)) return excess.map((row) => row.id);
  return excess.slice(0, Math.max(0, batch)).map((row) => row.id);
}

export function planLogDeletions(kind: LogKind, records: readonly LogRecord[], keepCount: number, cutoff: number, batch: number) {
  const cleanable = records.filter((record) =>
    record.outcome === "success" ||
    (record.outcome === "failed" && (kind === "sync-runs" || kind === "dead-letters")),
  );
  return pickExcess(cleanable, keepCount, cutoff, batch);
}

type TrashNode = { id: string; parentId: string; type: string; trashBatchId?: string | null };

export function trashTree<T extends TrashNode>(root: T, items: readonly T[]): T[] {
  if (root.type !== "folder") return [root];
  const children = new Map<string, T[]>();
  for (const item of items) {
    if ((item.trashBatchId ?? null) !== (root.trashBatchId ?? null)) continue;
    const siblings = children.get(item.parentId) ?? [];
    siblings.push(item);
    children.set(item.parentId, siblings);
  }
  const seen = new Set([root.id]);
  const result = [root];
  for (const item of result) {
    if (item.type !== "folder") continue;
    for (const child of children.get(item.id) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      result.push(child);
    }
  }
  return result;
}

export function pickExpiredTrash(items: readonly TrashCandidate[], cutoff: number, batch: number) {
  const byId = new Map(items.map(item => [item.id, item]));
  const expired = items.filter(item => {
    const parent = byId.get(item.parentId);
    if (parent?.type === "folder" && (parent.trashBatchId ?? null) === (item.trashBatchId ?? null)) return false;
    return item.deletedAt < cutoff;
  }).sort(byOldest);
  return expired.slice(0, Math.max(0, batch)).map(item => item.id);
}

export function planTrashPreview(items: readonly TrashCandidate[], cutoff: number): TrashPreview {
  const ids = new Set(pickExpiredTrash(items, cutoff, Number.POSITIVE_INFINITY));
  const rows = items.filter((item) => ids.has(item.id)).map((item) => {
    const covered = trashTree(item, items);
    const files = covered.filter((row) => row.type !== "folder");
    const bytes = files.reduce((sum, row) => sum + (row.size || 0), 0);
    return {
      id: item.id,
      name: item.name,
      deletedAt: item.deletedAt,
      size: item.type === "folder" ? bytes : item.size || 0,
      files: item.type === "folder" ? files.length : 1,
    };
  });
  return {
    count: rows.length,
    files: rows.reduce((sum, row) => sum + row.files, 0),
    bytes: rows.reduce((sum, row) => sum + row.size, 0),
    items: rows,
  };
}

// Sizes shown to people use KB and MB, never a raw byte count.
export function formatStorageSize(bytes: number) {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const kb = safe / 1000;
  const trim = (value: number) => {
    const text = value.toFixed(1);
    return text.endsWith(".0") ? text.slice(0, -2) : text;
  };
  if (kb < 1000) return `${kb === 0 ? "0" : kb < 10 ? trim(kb) : String(Math.round(kb))} KB`;
  const mb = kb / 1000;
  return `${mb < 10 ? trim(mb) : String(Math.round(mb))} MB`;
}
