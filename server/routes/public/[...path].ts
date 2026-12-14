import { getFile, isParentPublic } from "../../utils/db";
import { getDriver } from "../../storage/drivers";
import { serveObject } from "../../storage/drivers/serve";
import { ensureOwnerAndBucket } from "../../utils/owner";
import { toObjectPath } from "../../utils/namespace";

type PublicFile = NonNullable<Awaited<ReturnType<typeof getFile>>>;

function notFound(): never {
  throw createError({ status: 404, message: "Page not found" });
}

async function canRead(bucketName: string, file: PublicFile) {
  if (file.deletedAt || file.visibility === "private") return false;
  return file.visibility === "public" || await isParentPublic(bucketName, file.objectPath);
}

export default defineEventHandler(async (event) => {
  const { path } = getRouterParams(event);
  if (!path) return notFound();
  const { bucket } = await ensureOwnerAndBucket();
  const rel = decodeURIComponent(path);
  const fullPath = toObjectPath(bucket.name, rel);
  const file = await getFile(bucket.name, fullPath);
  if (!file || !await canRead(bucket.name, file)) return notFound();

  const target = file.type === "folder" ? await getFile(bucket.name, `${fullPath}/index.html`) : file;
  if (!target || target.type === "folder" || !await canRead(bucket.name, target)) return notFound();
  return serveObject(event, getDriver(target.storageId), target.objectPath);
});
