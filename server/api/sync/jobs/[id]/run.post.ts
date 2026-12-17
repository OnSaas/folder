import { ensureTickChain, startSyncRun } from "~~/server/sync/engine";

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") || "";
  const body = await readBody<{ retry?: boolean }>(event);
  const result = await startSyncRun(id, "manual", { retry: body?.retry === true });
  try {
    await ensureTickChain();
  } catch {
    // The manual run still succeeded; the tick chain can be restarted later.
  }
  return result;
});
