import { userRepository } from "~~/server/repositories/user";
import { davSettings, generateDavCredential } from "~~/server/utils/dav-credentials";
import { tError } from "~~/server/utils/i18n";

export default defineEventHandler(async (event) => {
  const { user } = await requireUserSession(event);
  const body = await readBody<{ note?: unknown }>(event);
  const note = typeof body?.note === "string" ? body.note.trim() : "";
  if (!note || note.length > 120) {
    throw createError({ status: 400, message: tError(event, "settings.davNoteInvalid") });
  }

  const { credential, password } = await generateDavCredential(note);
  const updated = user?.id && await userRepository.changeDavCredentials(user.id, (credentials) => [
    ...credentials,
    credential,
  ]);
  if (!updated) throw createError({ status: 404, message: tError(event, "errors.generic") });
  setResponseHeader(event, "Cache-Control", "no-store");
  return { settings: davSettings(updated), password };
});
