import { saveSyncDefaults } from "~~/server/utils/sync-defaults-store";

export default defineEventHandler(async (event) => {
  const next = await saveSyncDefaults(await readBody(event));
  if (!next) {
    throw createError({ status: 400, message: "Invalid sync defaults" });
  }
  return next;
});
