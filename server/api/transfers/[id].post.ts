import { getSyncStore } from "~~/server/sync/runtime";
import { getSyncQueue, sendSyncMessage } from "~~/server/sync/queue";

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") || "";
  const { operation } = await readBody<{ operation?: string }>(event) || {};
  if (operation !== "pause" && operation !== "cancel") {
    throw createError({ status: 400, message: "Invalid transfer action" });
  }
  const store = getSyncStore();
  if (!store) throw createError({ status: 409, message: "Run controls are unavailable" });
  const run = await store.getRun(id);
  if (!run) throw createError({ status: 404, message: "Run not found" });
  if (run.trigger === "immediate" && operation === "pause") {
    throw createError({ status: 409, message: "Immediate transfers can only be cancelled" });
  }
  if (!await store.requestStop(id, operation)) {
    throw createError({ status: 409, message: "The transfer has passed its cancellation checkpoint" });
  }
  if (run.trigger !== "immediate" && getSyncQueue()) {
    // Wake a run waiting for a delayed retry. The worker applies the request.
    const message = run.phase === "scan"
      ? { type: "scan" as const, runId: id }
      : { type: "batch" as const, runId: id, itemIds: [] };
    await sendSyncMessage(message);
  }
  return { ok: true };
});
