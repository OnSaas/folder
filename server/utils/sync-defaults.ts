export type SyncDefaults = {
  mode: "incremental" | "full";
  deletePolicy: "keep" | "trash" | "mirror";
  conflict: "newer" | "overwrite" | "skip";
  excludes: string;
  scheduleKind: "manual" | "interval" | "cron";
  everyMinutes: number;
  cronExpr: string;
  tz: string;
};

export const FALLBACK_SYNC_DEFAULTS: SyncDefaults = {
  mode: "incremental",
  deletePolicy: "keep",
  conflict: "newer",
  excludes: ".DS_Store, *.tmp",
  scheduleKind: "manual",
  everyMinutes: 60,
  cronExpr: "0 3 * * *",
  tz: "",
};

const MODES = new Set(["incremental", "full"]);
const DELETES = new Set(["keep", "trash", "mirror"]);
const CONFLICTS = new Set(["newer", "overwrite", "skip"]);
const SCHEDULES = new Set(["manual", "interval", "cron"]);

export function parseSyncDefaults(body: unknown): SyncDefaults | null {
  if (!body || typeof body !== "object") return null;
  const raw = body as Record<string, unknown>;
  const mode = String(raw.mode || "");
  const deletePolicy = String(raw.deletePolicy || "");
  const conflict = String(raw.conflict || "");
  const scheduleKind = String(raw.scheduleKind || "");
  if (!MODES.has(mode) || !DELETES.has(deletePolicy) || !CONFLICTS.has(conflict) || !SCHEDULES.has(scheduleKind)) {
    return null;
  }
  const minutes = Number(raw.everyMinutes);
  const everyMinutes = Number.isFinite(minutes)
    ? Math.min(10080, Math.max(1, Math.round(minutes)))
    : FALLBACK_SYNC_DEFAULTS.everyMinutes;
  const cronExpr = String(raw.cronExpr ?? FALLBACK_SYNC_DEFAULTS.cronExpr).trim().slice(0, 80);
  if (scheduleKind === "cron" && cronExpr.split(/\s+/).length !== 5) return null;
  const excludes = ("excludes" in raw ? String(raw.excludes ?? "") : FALLBACK_SYNC_DEFAULTS.excludes).slice(0, 500);
  return {
    mode: mode as SyncDefaults["mode"],
    deletePolicy: deletePolicy as SyncDefaults["deletePolicy"],
    conflict: conflict as SyncDefaults["conflict"],
    excludes,
    scheduleKind: scheduleKind as SyncDefaults["scheduleKind"],
    everyMinutes,
    cronExpr: cronExpr || FALLBACK_SYNC_DEFAULTS.cronExpr,
    tz: String(raw.tz ?? "").trim().slice(0, 80),
  };
}

export function resolveSyncDefaults(stored: unknown): SyncDefaults {
  return parseSyncDefaults(stored) ?? { ...FALLBACK_SYNC_DEFAULTS };
}

// New key wins. A valid legacy record is copied forward. Corrupt records do not
// overwrite a missing policy with the factory defaults.
export function chooseStoredSyncDefaults(current: unknown, legacy?: unknown): {
  value: SyncDefaults;
  migrate: SyncDefaults | null;
} {
  const parsedCurrent = parseSyncDefaults(current);
  if (parsedCurrent) return { value: parsedCurrent, migrate: null };
  const parsedLegacy = parseSyncDefaults(legacy);
  if (parsedLegacy) return { value: parsedLegacy, migrate: parsedLegacy };
  return { value: { ...FALLBACK_SYNC_DEFAULTS }, migrate: null };
}
