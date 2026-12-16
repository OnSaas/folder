import { userRepository } from "~~/server/repositories/user";
import { randomUUID } from "node:crypto";
import {
  davSettings,
  parseDavNote,
  randomDavPassword,
  sealDavPassword,
} from "~~/server/utils/dav-credentials";
import { tError } from "~~/server/utils/i18n";

export default defineEventHandler(async (event) => {
  const { user } = await requireUserSession(event);
  const body = await readBody<{ note?: unknown; password?: unknown; generate?: unknown }>(event);
  const note = parseDavNote(body?.note);
  if (!note) throw createError({ status: 400, message: tError(event, "settings.davNoteInvalid") });
  const generate = body?.generate === true || body?.password === undefined;
  if (body?.generate !== undefined && body.generate !== true) {
    throw createError({ status: 400, message: tError(event, "errors.generic") });
  }
  if (body?.generate === true && body.password !== undefined) {
    throw createError({ status: 400, message: tError(event, "errors.generic") });
  }
  if (!generate && (typeof body?.password !== "string" || body.password.length === 0)) {
    throw createError({ status: 400, message: tError(event, "settings.davPasswordRequired") });
  }

  const password = generate ? randomDavPassword() : body!.password as string;
  const credential = {
    id: randomUUID(),
    note,
    createdAt: Date.now(),
    enabled: true,
    encryptedPassword: await sealDavPassword(event, password),
  };
  const updated = user?.id && await userRepository.changeDavCredentials(user.id, (credentials) => [
    ...credentials,
    credential,
  ]);
  if (!updated) throw createError({ status: 404, message: tError(event, "errors.generic") });
  setResponseHeader(event, "Cache-Control", "no-store");
  return { settings: await davSettings(updated, true), password };
});
