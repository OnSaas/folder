import {
  AUTOCLEAN_LOG_BATCH,
  AUTOCLEAN_TRASH_BATCH,
  LOG_KINDS,
  ageCutoff,
  parseAutocleanSettings,
  planLogDeletions,
  planTrashPreview,
  pickExpiredTrash,
  resolveAutocleanSettings,
  shouldThrottle,
  type AutocleanSettings,
  type TrashPreview,
} from "../../shared/utils/autoclean";
import { currentDirectory } from "./directory";
import type { AutocleanDirectory } from "./types";

export type AutocleanResult = {
  skipped: "disabled" | "throttled" | "idle" | null;
  deletedLogs: number;
  deletedTrash: number;
  failed: number;
};

function named(error: unknown) {
  return error instanceof Error ? error.name : "error";
}

export async function readAutocleanSettings(directory: AutocleanDirectory = currentDirectory()): Promise<AutocleanSettings> {
  return resolveAutocleanSettings(await directory.readSettings());
}

export async function saveAutocleanSettings(body: unknown, directory: AutocleanDirectory = currentDirectory()) {
  const next = parseAutocleanSettings(body);
  if (!next) return null;
  await directory.writeSettings(next);
  return next;
}

export async function previewAutocleanTrash(days: number, now = Date.now(), directory: AutocleanDirectory = currentDirectory()): Promise<TrashPreview | null> {
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 3650) return null;
  const items = await directory.listTrash();
  return planTrashPreview(items, ageCutoff(now, days));
}

export async function runAutoclean(now = Date.now(), directory: AutocleanDirectory = currentDirectory()): Promise<AutocleanResult> {
  const settings = resolveAutocleanSettings(await directory.readSettings());
  if (!settings.logsEnabled && !settings.trashEnabled) {
    return { skipped: "disabled", deletedLogs: 0, deletedTrash: 0, failed: 0 };
  }
  const state = await directory.readState();
  if (shouldThrottle(state?.lastRunAt, now)) {
    return { skipped: "throttled", deletedLogs: 0, deletedTrash: 0, failed: 0 };
  }

  let deletedLogs = 0;
  let deletedTrash = 0;
  let failed = 0;
  if (settings.logsEnabled) {
    const cutoff = ageCutoff(now, settings.logKeepDays);
    for (const kind of LOG_KINDS) {
      try {
        const records = await directory.listLogs(kind);
        const ids = planLogDeletions(kind, records, settings.logKeepCount, cutoff, AUTOCLEAN_LOG_BATCH);
        if (!ids.length) continue;
        const result = await directory.deleteLogs(kind, ids);
        deletedLogs += result.deleted.length;
        failed += result.failed.length;
      } catch (error) {
        failed += 1;
        console.error("Automatic cleanup skipped one log group", kind, named(error));
      }
    }
  }
  if (settings.trashEnabled) {
    try {
      const items = await directory.listTrash();
      const ids = pickExpiredTrash(items, ageCutoff(now, settings.trashDays), AUTOCLEAN_TRASH_BATCH);
      if (ids.length) {
        const result = await directory.purgeTrash(ids);
        deletedTrash += result.deleted.length;
        failed += result.failed.length;
      }
    } catch (error) {
      failed += 1;
      console.error("Automatic cleanup skipped trash", named(error));
    }
  }

  if (deletedLogs + deletedTrash > 0) {
    try {
      await directory.writeState({ lastRunAt: now });
    } catch (error) {
      console.error("Automatic cleanup clock was not saved", named(error));
    }
  }
  const empty = deletedLogs + deletedTrash + failed === 0;
  return { skipped: empty ? "idle" : null, deletedLogs, deletedTrash, failed };
}
