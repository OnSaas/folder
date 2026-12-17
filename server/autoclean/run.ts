import {
  ageCutoff,
  parseAutocleanSettings,
  planTrashPreview,
  resolveAutocleanSettings,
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
  return directory.clean(settings, now);
}
