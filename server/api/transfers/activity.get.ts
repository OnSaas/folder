import { listFileEvents } from "~~/server/utils/file-events";
import { toDisplayPath } from "~~/server/utils/namespace";

export default defineEventHandler(async () => {
  const events = await listFileEvents({ newestFirst: true, limit: 50 });
  return events.map(event => ({
    id: event.id,
    operation: event.op,
    source: event.source,
    storageName: event.storageName,
    path: event.source === "transfer" ? event.path : toDisplayPath(event.bucketName, event.path),
    previousPath: event.previousPath
      ? toDisplayPath(event.bucketName, event.previousPath)
      : null,
    createdAt: event.createdAt,
  }));
});
