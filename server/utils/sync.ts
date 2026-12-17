import type { SyncJob, SyncRun } from "../storage/types";
import { storageRepository } from "../repositories/storage";
import { sanitizeObjectPath } from "./object-path";
import { INVALID_CRON_SCHEDULE, nextRunAt, shouldCopy } from "./sync-match";
import { normalizeSyncFolders, scopeError } from "./sync-scope";
import { requireSyncStore } from "../sync/runtime";
import { startSyncRun } from "../sync/engine";

export { shouldCopy } from "./sync-match";

export async function runSyncJob(
  job: SyncJob,
  trigger: SyncRun["trigger"],
  now = Date.now(),
  retry = false
) {
  const store = requireSyncStore();
  return startSyncRun(job.id, trigger === "manual" ? "manual" : "schedule", {
    store,
    now,
    retry,
  });
}

export async function tickDueJobs(now = Date.now()) {
  const store = requireSyncStore();
  const { runSchedulerTick } = await import("../sync/engine");
  return runSchedulerTick({ store, now });
}

export function parseJobBody(
  body: any,
  existing?: SyncJob | null
): Omit<SyncJob, "id" | "createdAt" | "updatedAt" | "schemaVersion"> {
  const existingMode = existing?.mode || "incremental";
  const modeRaw = String(body.mode || existingMode);
  const mode: SyncJob["mode"] =
    modeRaw === "full" || modeRaw === "transfer" ? modeRaw : "incremental";
  const sourceStorageId = String(
    body.sourceStorageId ?? existing?.sourceStorageId ?? "primary"
  );
  const targetStorageId = String(body.targetStorageId || existing?.targetStorageId || "");
  if (!targetStorageId) {
    throw createError({ status: 400, message: "Target storage is required" });
  }
  if (sourceStorageId === targetStorageId) {
    throw createError({ status: 400, message: "Source and target storage must differ" });
  }
  const scheduleKind = String(body.schedule?.kind || existing?.schedule.kind || "manual");
  let schedule: SyncJob["schedule"] = { kind: "manual" };
  if (scheduleKind === "interval") {
    schedule = {
      kind: "interval",
      everyMinutes: Math.max(
        1,
        Number(
          body.schedule?.everyMinutes ??
            (existing?.schedule.kind === "interval" ? existing.schedule.everyMinutes : 60)
        ) || 60
      ),
    };
  } else if (scheduleKind === "cron") {
    const previous = existing?.schedule.kind === "cron" ? existing.schedule : undefined;
    const expr = String(body.schedule?.expr ?? previous?.expr ?? "0 * * * *").trim();
    const tz = String(body.schedule?.tz ?? previous?.tz ?? "UTC").trim();
    schedule = { kind: "cron", expr, tz };
    if (nextRunAt(schedule, Date.now()) === undefined) {
      throw createError({ status: 400, message: INVALID_CRON_SCHEDULE });
    }
  }
  const sourcePrefix = sanitizeObjectPath(body.sourcePrefix ?? existing?.sourcePrefix ?? "");
  const sourceFolders = normalizeSyncFolders(
    Object.hasOwn(body, "sourceFolders") ? body.sourceFolders : existing?.sourceFolders ?? [],
    sourcePrefix
  );
  if (sourceFolders.length && existing && sourceStorageId !== (existing.sourceStorageId || "primary") &&
    !Object.hasOwn(body, "sourceFolders")) {
    throw scopeError("Choose folders again after changing the source storage");
  }
  const targetPrefix = sanitizeObjectPath(body.targetPrefix ?? existing?.targetPrefix ?? "");
  const excludes = Array.isArray(body.excludes)
    ? body.excludes.map((item: unknown) => String(item)).filter(Boolean)
    : existing?.excludes || [".DS_Store", "*.tmp"];
  const includes = Array.isArray(body.includes)
    ? body.includes.map((item: unknown) => String(item)).filter(Boolean)
    : existing?.includes || ["*"];
  const deletePolicy =
    body.deletePolicy === "trash" || body.deletePolicy === "mirror" || body.deletePolicy === "keep"
      ? body.deletePolicy
      : existing?.deletePolicy || "keep";
  const mirrorDeletes = Boolean(
    body.mirrorDeletes ??
      existing?.mirrorDeletes ??
      (existing?.deletePolicy === "mirror" || existing?.deletePolicy === "trash")
  );
  if (deletePolicy === "mirror" && !mirrorDeletes) {
    throw createError({
      status: 400,
      message: "Mirror deletion requires mirrorDeletes=true",
    });
  }
  const retriesRaw = Number(body.retries ?? existing?.retries ?? 3);
  const retries = Math.max(0, Math.min(10, Number.isFinite(retriesRaw) ? retriesRaw : 3));
  const deleteThresholdRaw = Number(body.deleteThreshold ?? existing?.deleteThreshold ?? 100);
  const deleteThreshold = Math.max(
    0,
    Number.isFinite(deleteThresholdRaw) ? deleteThresholdRaw : 100
  );
  return {
    name: String(body.name || existing?.name || "Sync"),
    enabled: Boolean(body.enabled ?? existing?.enabled ?? true),
    sourceStorageId,
    sourcePrefix,
    sourceFolders,
    targetStorageId,
    targetPrefix,
    mode,
    deletePolicy,
    conflict:
      body.conflict === "overwrite" || body.conflict === "skip" || body.conflict === "newer"
        ? body.conflict
        : existing?.conflict || "newer",
    includes,
    excludes,
    schedule,
    eventTrigger: Boolean(body.eventTrigger ?? existing?.eventTrigger ?? scheduleKind !== "manual"),
    retries,
    mirrorDeletes,
    deleteThreshold,
    deleteSource: Boolean(body.deleteSource ?? existing?.deleteSource ?? false),
    weeklyFullVerify: Boolean(body.weeklyFullVerify ?? existing?.weeklyFullVerify ?? false),
    pausedReason: existing?.pausedReason === INVALID_CRON_SCHEDULE ? null : existing?.pausedReason ?? null,
    lastRunAt: existing?.lastRunAt,
    lastSuccessStartedAt: existing?.lastSuccessStartedAt,
    nextRunAt: existing?.nextRunAt ?? nextRunAt(schedule, Date.now()),
    failedPaths: existing?.failedPaths || [],
  };
}

export async function assertTargetStorage(id: string) {
  const rec = await storageRepository.get(id);
  if (!rec || rec.readOnly) {
    throw createError({ status: 400, message: "Target storage not found" });
  }
  if (rec.enabled === false) {
    throw createError({ status: 503, message: "Target storage is disabled" });
  }
  return rec;
}

export async function assertSourceStorage(id: string) {
  const rec = await storageRepository.get(id);
  if (!rec) throw createError({ status: 400, message: "Source storage not found" });
  if (rec.enabled === false) throw createError({ status: 503, message: "Source storage is disabled" });
  return rec;
}
