import { nudgeAutoclean } from "~~/server/autoclean/nudge";
import { listFileEvents } from "~~/server/utils/file-events";
import { toDisplayPath } from "~~/server/utils/namespace";
import { storageRepository } from "~~/server/repositories/storage";
import { displayStorageName } from "~~/server/utils/storages";

export default defineEventHandler(async (event) => {
  const events = await listFileEvents({ newestFirst: true, limit: 50 });
  const primaryName = (await storageRepository.get("primary"))?.name || "System";
  const listing = events.map((entry) => ({
    id: entry.id,
    operation: entry.op,
    source: entry.source,
    storageName: displayStorageName(entry.storageName, primaryName),
    path: entry.source === "transfer" ? entry.path : toDisplayPath(entry.bucketName, entry.path),
    previousPath: entry.previousPath
      ? toDisplayPath(entry.bucketName, entry.previousPath)
      : null,
    createdAt: entry.createdAt,
  }));
  await nudgeAutoclean(event);
  return listing;
});
