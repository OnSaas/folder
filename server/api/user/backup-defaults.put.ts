import { saveSyncDefaults } from "~~/server/utils/sync-defaults-store";

// Old path. Writes the new key so a legacy client does not leave the policy behind.
export default defineEventHandler(async (event) => {
  const next = await saveSyncDefaults(await readBody(event));
  if (!next) {
    throw createError({ status: 400, message: "Invalid sync defaults" });
  }
  return next;
});
