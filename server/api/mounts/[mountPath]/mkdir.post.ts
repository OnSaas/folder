import { mountObjectPath, assertWritable, invalidateList, resolveMount } from "~~/server/utils/mounts";

export default defineEventHandler(async (event) => {
  const { mountPath } = getRouterParams(event);
  const body = await readBody(event);
  const path = mountObjectPath(body?.path);
  const { rec, driver } = await resolveMount(mountPath);
  assertWritable(rec);
  if (!driver.mkdir) throw createError({ status: 400, message: "Driver cannot mkdir" });
  await driver.mkdir(path);
  await invalidateList(rec, path);
  return { ok: true };
});
