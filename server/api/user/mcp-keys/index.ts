import { userRepository } from "../../../repositories/user";
import { createMcpKey, MAX_MCP_KEYS, MCP_KEY_PATTERN, MCP_PERMISSIONS, listMcpKeys, findMcpKey } from "../../../mcp/keys";
import { parseDavNote } from "../../../utils/dav-credentials";
import { getStorageSecret } from "../../../utils/storage-secret";
import { tError } from "../../../utils/i18n";

export default defineEventHandler(async event => {
  const { user } = await requireUserSession(event);
  if (!user?.id) throw createError({ status: 401 });
  setResponseHeader(event, "Cache-Control", "no-store");

  if (event.method === "GET") {
    const record = await userRepository.getMcpUser(user.id);
    return { keys: listMcpKeys(record?.mcpKeys) };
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
  const permission = body.permission ?? "file-read";
  if (!MCP_PERMISSIONS.includes(permission)) throw createError({ status: 400 });
  const key = await createMcpKey(note, body.key, secret, permission);
  const updated = await userRepository.changeMcpKeys(user.id, keys => {
    if (keys.length >= MAX_MCP_KEYS || (body.key && findMcpKey(keys.map(row => ({ ...row, enabled: true })), body.key))) {
      throw createError({ status: 409, message: tError(event, "settings.mcpKeyConflict") });
    }
    return [...keys, key];
  });
  if (!updated) throw createError({ status: 404 });
  return { keys: listMcpKeys(updated.mcpKeys) };
});
