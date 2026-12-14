import { listFileEvents } from "~~/server/utils/file-events";
import { toDisplayPath } from "~~/server/utils/namespace";
import { storageRepository } from "~~/server/repositories/storage";
import { displayStorageName } from "~~/server/utils/storages";

export default defineEventHandler(async () => {
  const events = await listFileEvents({ newestFirst: true, limit: 50 });
  const primaryName = (await storageRepository.get("primary"))?.name || "System";
  return events.map(event => ({
    id: event.id,
    operation: event.op,
    source: event.source,
    storageName: displayStorageName(event.storageName, primaryName),
    path: event.source === "transfer" ? event.path : toDisplayPath(event.bucketName, event.path),
    previousPath: event.previousPath
      ? toDisplayPath(event.bucketName, event.previousPath)
      : null,
    createdAt: event.createdAt,
  }));
});
