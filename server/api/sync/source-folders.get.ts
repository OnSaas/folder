import { listSyncSourceFolders } from "~~/server/sync/source-folders";
import { normalizeSyncFolder } from "~~/server/utils/sync-scope";

export default defineEventHandler(async (event) => {
  const query = getQuery(event);
  const storage = typeof query.storage === "string" && query.storage ? query.storage : "primary";
  const path = query.path === undefined || query.path === "" ? "" : normalizeSyncFolder(query.path);
  const cursor = typeof query.cursor === "string" ? query.cursor : undefined;
  return listSyncSourceFolders(storage, path, cursor);
});
