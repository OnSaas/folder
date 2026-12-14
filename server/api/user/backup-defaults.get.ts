import { keys } from "~~/server/storage/keys";
import { getJson } from "~~/server/storage/kv";
import { resolveBackupDefaults } from "~~/server/utils/backup-defaults";

export default defineEventHandler(async () => {
  const stored = await getJson(keys.backupDefaults());
  return resolveBackupDefaults(stored);
});
