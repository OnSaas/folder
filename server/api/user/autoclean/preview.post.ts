import { previewAutocleanTrash } from "~~/server/autoclean/run";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const days = body && typeof body === "object" ? Number((body as { trashDays?: unknown }).trashDays) : NaN;
  const preview = await previewAutocleanTrash(days);
  if (!preview) throw createError({ status: 400, message: "Invalid automatic cleanup settings" });
  return preview;
});