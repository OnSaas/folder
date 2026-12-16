import { keys } from "~~/server/storage/keys";
import { setJson } from "~~/server/storage/kv";
import { tError } from "~~/server/utils/i18n";

export default defineEventHandler(async (event) => {
  await requireUserSession(event);
  const body = await readBody<{ username?: unknown }>(event);
  const username = typeof body?.username === "string" ? body.username.trim() : "";
  if (!username || username.includes(":") || /[\x00-\x1f\x7f]/.test(username)) {
    throw createError({ status: 400, message: tError(event, "settings.davUsernameInvalid") });
  }
  await setJson(keys.davDisplayName(), username);
  return { username };
});
