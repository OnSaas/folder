import { userRepository } from "../../../repositories/user";
import { revealMcpKeys } from "../../../mcp/keys";

export default defineEventHandler(async event => {
  const { user } = await requireUserSession(event);
  if (!user?.id) throw createError({ status: 401 });
  setResponseHeader(event, "Cache-Control", "no-store");

  if (event.method !== "PATCH" && event.method !== "DELETE") {
    setResponseHeader(event, "Allow", "PATCH, DELETE");
    throw createError({ status: 405 });
  }
  const id = getRouterParam(event, "id");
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
  return { keys: await revealMcpKeys(updated.mcpKeys) };
});
