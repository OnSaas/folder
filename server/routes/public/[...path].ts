import { getFile, isParentPublic } from "~~/server/utils/db";
import { getDriver } from "~~/server/storage/drivers";
import { serveObject } from "~~/server/storage/drivers/serve";
import { ensureOwnerAndBucket } from "~~/server/utils/owner";
import { toObjectPath } from "~~/server/utils/namespace";

export default defineEventHandler(async (event) => {
  const params = getRouterParams(event);
  if (!params.path) {
    throw createError({
      status: 404,
      message: "Page not found",
    });
  }
  const { bucket } = await ensureOwnerAndBucket();
  const rel = decodeURIComponent(params.path);
  const fullPath = toObjectPath(bucket.name, rel);
  const file = await getFile(bucket.name, fullPath);
  if (!file) {
    throw createError({
      status: 404,
      message: "Page not found",
    });
  }
  const driver = getDriver(file.storageId || "primary");
  if (file.visibility === "public") {
    return await serveObject(event, driver, fullPath);
  }
  const isPublic = await isParentPublic(bucket.name, fullPath);
  if (!isPublic) {
    throw createError({
      status: 404,
      message: "Page not found",
    });
  }
  if (file.type === "folder") {
    const indexFile = await getFile(bucket.name, toObjectPath(bucket.name, `${rel}/index.html`));
    if (indexFile) {
      return await serveObject(
        event,
        getDriver(indexFile.storageId || "primary"),
        toObjectPath(bucket.name, `${rel}/index.html`)
      );
    }
  } else {
    return await serveObject(event, driver, fullPath);
  }
});
