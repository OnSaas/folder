import { userRepository } from "../../../repositories/user";
import { createMcpKey, MAX_MCP_KEYS, MCP_KEY_PATTERN, revealMcpKeys } from "../../../mcp/keys";
import { parseDavNote } from "../../../utils/dav-credentials";
import { getStorageSecret } from "../../../utils/storage-secret";
import { timingSafeEqual } from "../../../utils/password";
import { tError } from "../../../utils/i18n";

export default defineEventHandler(async event => {
  const { user } = await requireUserSession(event);
  if (!user?.id) throw createError({ status: 401 });
  setResponseHeader(event, "Cache-Control", "no-store");

  if (event.method === "GET") {
    const record = await userRepository.get(user.id);
    return { keys: await revealMcpKeys(record?.mcpKeys) };
  }
  if (event.method !== "POST") {
    setResponseHeader(event, "Allow", "GET, POST");
    throw createError({ status: 405 });
  }

  const body = await readBody(event);
  const note = parseDavNote(body?.note);
  if (!note) throw createError({ status: 400, message: tError(event, "settings.davNoteInvalid") });
  if (body.key !== undefined && (typeof body.key !== "string" || !MCP_KEY_PATTERN.test(body.key))) {
    throw createError({ status: 400, message: tError(event, "settings.mcpKeyFormat") });
  }
  const secret = getStorageSecret();
  if (!secret) throw createError({ status: 503, message: tError(event, "settings.davSecretMissing") });
  const key = await createMcpKey(note, body.key, secret);
  const updated = await userRepository.changeMcpKeys(user.id, keys => {
    if (keys.length >= MAX_MCP_KEYS || keys.some(row => timingSafeEqual(row.verifier, key.verifier))) {
      throw createError({ status: 409, message: tError(event, "settings.mcpKeyConflict") });
    }
    return [...keys, key];
  });
  if (!updated) throw createError({ status: 404 });
  return { keys: await revealMcpKeys(updated.mcpKeys) };
});
