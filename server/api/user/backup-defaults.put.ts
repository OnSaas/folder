import { keys } from "~~/server/storage/keys";
import { setJson } from "~~/server/storage/kv";
import { parseBackupDefaults } from "~~/server/utils/backup-defaults";

export default defineEventHandler(async (event) => {
  const next = parseBackupDefaults(await readBody(event));
  if (!next) {
    throw createError({ status: 400, message: "Invalid backup defaults" });
  }
  await setJson(keys.backupDefaults(), next);
  return next;
});
