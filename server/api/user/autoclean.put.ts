import { saveAutocleanSettings } from "~~/server/autoclean/run";

export default defineEventHandler(async (event) => {
  const next = await saveAutocleanSettings(await readBody(event));
  if (!next) throw createError({ status: 400, message: "Invalid automatic cleanup settings" });
  return next;
});
