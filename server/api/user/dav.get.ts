import { userRepository } from "~~/server/repositories/user";
import { davSettings } from "~~/server/utils/dav-credentials";
import { tError } from "~~/server/utils/i18n";

export default defineEventHandler(async (event) => {
  const { user } = await requireUserSession(event);
  const record = user?.id && await userRepository.get(user.id);
  const migrated = record && await userRepository.migrateDav(record);
  if (!migrated) throw createError({ status: 404, message: tError(event, "errors.generic") });
  setResponseHeader(event, "Cache-Control", "no-store");
  return davSettings(migrated, true);
});
