import { userRepository } from "~~/server/repositories/user";
import { tError } from "~~/server/utils/i18n";

export default defineEventHandler(async (event) => {
  const { user } = await requireUserSession(event);
  if (!user?.id) {
    throw createError({ status: 401, message: tError(event, "errors.unauthorized") });
  }
  const record = await userRepository.get(user.id);
  return {
    enabled: Boolean(record?.davUsername && (record.davPassword || record.davPasswordHash)),
    path: "/dav",
    paths: ["/dav", "/webdav"],
    username: record?.davUsername || "",
    resetRecommended: Boolean(record?.davPassword || (record?.davPasswordHash && !record.davPasswordHash.startsWith("pbkdf2$"))),
  };
});
