import { clearFileEvents, deleteFileEvent } from "../utils/file-events";
import { getSyncStore } from "./runtime";

export async function removeTransferRecord(id: string) {
  const store = getSyncStore();
  if (!store) throw createError({ status: 409, message: "Transfer records are unavailable" });
  const result = await store.deleteRun(id);
  if (result === "not-found") throw createError({ status: 404, message: "Run not found" });
  if (result === "active") throw createError({ status: 409, message: "Running or queued transfers cannot be deleted" });
  return { ok: true };
}

export async function clearTransferRecords() {
  const store = getSyncStore();
  if (!store) throw createError({ status: 409, message: "Transfer records are unavailable" });
  return store.deleteFinishedRuns();
}

export async function removeActivityRecord(id: string) {
  const result = await deleteFileEvent(id);
  if (result === "not-found") throw createError({ status: 404, message: "Activity not found" });
  if (result === "pending") throw createError({ status: 409, message: "Pending activity cannot be deleted" });
  return { ok: true };
}

export async function clearActivityRecords() {
  return clearFileEvents();
}
