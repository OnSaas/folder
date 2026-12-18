import { userRepository } from "../../../repositories/user";
import { listMcpKeys, revealMcpKey } from "../../../mcp/keys";

export default defineEventHandler(async event => {
  const { user } = await requireUserSession(event);
  if (!user?.id) throw createError({ status: 401 });
  setResponseHeader(event, "Cache-Control", "no-store");

  const id = getRouterParam(event, "id");
  if (event.method === "GET") {
    const record = await userRepository.getMcpUser(user.id);
    const key = record?.mcpKeys?.find(row => row.id === id);
    if (!key) throw createError({ status: 404 });
    return { key: await revealMcpKey(key) };
  }

  if (event.method !== "PATCH" && event.method !== "DELETE") {
    setResponseHeader(event, "Allow", "GET, PATCH, DELETE");
    throw createError({ status: 405 });
  }
  const remove = event.method === "DELETE";
  const enabled = remove ? undefined : (await readBody(event))?.enabled;
  if (!remove && typeof enabled !== "boolean") throw createError({ status: 400 });

  const updated = await userRepository.changeMcpKeys(user.id, keys => {
    const current = keys.find(row => row.id === id);
    if (!current) throw createError({ status: 404 });
    if (remove) return keys.filter(row => row !== current);
    if (current.enabled === enabled) return keys;
    return keys.map(row => row === current ? { ...row, enabled: Boolean(enabled) } : row);
  });
  if (!updated) throw createError({ status: 404 });
  return { keys: listMcpKeys(updated.mcpKeys) };
});
