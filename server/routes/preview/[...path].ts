import { decodeObjectUrlPath } from "../../utils/object-path";
import { getDriver, trashObjectKey } from "~~/server/storage/drivers";
import { serveObject } from "~~/server/storage/drivers/serve";
import { verifyBucket } from "~~/server/utils/permission";
import { getFile } from "~~/server/utils/db";
import { toObjectPath } from "~~/server/utils/namespace";

export default defineEventHandler(async (event) => {
  const { bucket } = await verifyBucket(event);
  const params = getRouterParams(event);
  const query = getQuery(event);
  if (!params.path) {
    throw createError({
      status: 404,
      message: "Page not found",
    });
  }
  let deletedAt;
  if (query.trashed) {
    deletedAt = new Date(query.trashed as string);
  }
  const fullPath = toObjectPath(bucket.name, decodeObjectUrlPath(params.path));
  const file = await getFile(bucket.name, fullPath, deletedAt);
  if (!file) {
    throw createError({
      status: 404,
      message: "Page not found",
    });
  }
  if (file.type !== "folder") {
    const filePath = deletedAt
      ? file.trashKey || trashObjectKey(fullPath, deletedAt.getTime())
      : fullPath;
    return serveObject(event, getDriver(file.storageId || "primary"), filePath);
  } else {
    throw createError({
      status: 404,
      message: "Not a File",
    });
  }
});
