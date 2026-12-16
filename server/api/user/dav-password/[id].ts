import { userRepository } from "~~/server/repositories/user";
import {
  davSettings,
  parseDavNote,
  randomDavPassword,
  sealDavPassword,
} from "~~/server/utils/dav-credentials";
import type { DavCredential } from "~~/server/storage/types";
import { tError } from "~~/server/utils/i18n";

export default defineEventHandler(async (event) => {
  const { user } = await requireUserSession(event);
  const method = getMethod(event);
  if (method !== "PATCH" && method !== "DELETE") throw createError({ status: 405 });

  const id = getRouterParam(event, "id");
  const body = method === "PATCH"
    ? await readBody<{ enabled?: unknown; note?: unknown; password?: unknown; generate?: unknown }>(event)
    : null;
  const { enabled, note: rawNote, password, generate } = body ?? {};
  if (method === "PATCH" && (
    (enabled === undefined && rawNote === undefined && password === undefined && generate === undefined)
    || (enabled !== undefined && typeof enabled !== "boolean")
    || (generate !== undefined && (generate !== true || password !== undefined))
  )) {
    throw createError({ status: 400, message: tError(event, "errors.generic") });
  }
  const note = rawNote === undefined ? undefined : parseDavNote(rawNote);
  if (rawNote !== undefined && !note) {
    throw createError({ status: 400, message: tError(event, "settings.davNoteInvalid") });
  }
  if (password !== undefined && (typeof password !== "string" || password.length === 0)) {
    throw createError({ status: 400, message: tError(event, "settings.davPasswordRequired") });
  }
  const nextPassword = generate === true ? randomDavPassword() : password;
  const encryptedPassword = typeof nextPassword === "string"
    ? await sealDavPassword(event, nextPassword)
    : undefined;

  const updated = user?.id && await userRepository.changeDavCredentials(user.id, (credentials) => {
    const current = credentials.find((credential) => credential.id === id);
    if (!current) throw createError({ status: 404, message: tError(event, "errors.generic") });
    if (method === "DELETE") return credentials.filter((credential) => credential !== current);
    const noteChanged = note !== undefined && note !== current.note;
    const enabledChanged = enabled !== undefined && enabled !== current.enabled;
    if (!noteChanged && !enabledChanged && !encryptedPassword) return credentials;
    const next: DavCredential = {
      ...current,
      note: note ?? current.note,
      enabled: enabled ?? current.enabled,
    };
    if (encryptedPassword) {
      delete next.hash;
      next.encryptedPassword = encryptedPassword;
    }
    return credentials.map((credential) => credential === current ? next : credential);
  });
  if (!updated) throw createError({ status: 404, message: tError(event, "errors.generic") });
  setResponseHeader(event, "Cache-Control", "no-store");
  return davSettings(updated, true);
});
