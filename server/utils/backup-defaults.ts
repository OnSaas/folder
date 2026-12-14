export type BackupDefaults = {
  mode: "incremental" | "full";
  deletePolicy: "keep" | "trash" | "mirror";
  conflict: "newer" | "overwrite" | "skip";
  excludes: string;
  scheduleKind: "manual" | "interval" | "cron";
  everyMinutes: number;
  cronExpr: string;
  tz: string;
};

export const FALLBACK_BACKUP_DEFAULTS: BackupDefaults = {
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

export function parseBackupDefaults(body: unknown): BackupDefaults | null {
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
    : FALLBACK_BACKUP_DEFAULTS.everyMinutes;
  const cronExpr = String(raw.cronExpr ?? FALLBACK_BACKUP_DEFAULTS.cronExpr).trim().slice(0, 80);
  if (scheduleKind === "cron" && cronExpr.split(/\s+/).length !== 5) return null;
  const excludes = ("excludes" in raw ? String(raw.excludes ?? "") : FALLBACK_BACKUP_DEFAULTS.excludes).slice(0, 500);
  return {
    mode: mode as BackupDefaults["mode"],
    deletePolicy: deletePolicy as BackupDefaults["deletePolicy"],
    conflict: conflict as BackupDefaults["conflict"],
    excludes,
    scheduleKind: scheduleKind as BackupDefaults["scheduleKind"],
    everyMinutes,
    cronExpr: cronExpr || FALLBACK_BACKUP_DEFAULTS.cronExpr,
    tz: String(raw.tz ?? "").trim().slice(0, 80),
  };
}

export function resolveBackupDefaults(stored: unknown): BackupDefaults {
  return parseBackupDefaults(stored) ?? { ...FALLBACK_BACKUP_DEFAULTS };
}
