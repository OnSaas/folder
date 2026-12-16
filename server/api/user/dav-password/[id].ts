import { userRepository } from "~~/server/repositories/user";
import { davSettings } from "~~/server/utils/dav-credentials";
import { tError } from "~~/server/utils/i18n";

export default defineEventHandler(async (event) => {
  const { user } = await requireUserSession(event);
  const method = getMethod(event);
  if (method !== "PATCH" && method !== "DELETE") {
    throw createError({ status: 405 });
  }

  const id = getRouterParam(event, "id");
  const body = method === "PATCH" ? await readBody<{ enabled?: unknown }>(event) : null;
  const enabled = body?.enabled;
  if (method === "PATCH" && typeof enabled !== "boolean") {
    throw createError({ status: 400, message: tError(event, "errors.generic") });
  }

  const updated = user?.id && await userRepository.changeDavCredentials(user.id, (credentials) => {
    const current = credentials.find((credential) => credential.id === id);
    if (!current) throw createError({ status: 404, message: tError(event, "errors.generic") });
    if (typeof enabled !== "boolean") return credentials.filter((credential) => credential !== current);
    if (current.enabled === enabled) return credentials;
    return credentials.map((credential) => credential === current ? { ...credential, enabled } : credential);
  });
  if (!updated) throw createError({ status: 404, message: tError(event, "errors.generic") });
  setResponseHeader(event, "Cache-Control", "no-store");
  return davSettings(updated);
});
