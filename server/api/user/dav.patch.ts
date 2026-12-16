import { inspectDavUsername, setDavDisplayUsername } from "~~/server/utils/dav-credentials";
import { tError } from "~~/server/utils/i18n";

export default defineEventHandler(async (event) => {
  await requireUserSession(event);
  const body = await readBody<{ username?: unknown }>(event);
  const parsed = inspectDavUsername(body?.username);
  if (!parsed.ok) {
    const key = parsed.reason === "required"
      ? "settings.davUsernameRequired"
      : "settings.davUsernameInvalid";
    throw createError({ status: 400, message: tError(event, key) });
  }
  await setDavDisplayUsername(parsed.value);
  setResponseHeader(event, "Cache-Control", "no-store");
  return { username: parsed.value };
});
