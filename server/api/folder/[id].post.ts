import { getDriver } from "~~/server/storage/drivers";
import { recordFileEvent } from "~~/server/utils/file-events";
import { fileRepository } from "~~/server/repositories/file";
import { tError } from "~~/server/utils/i18n";

export default defineEventHandler(async (event) => {
  const { bucket, user } = await verifyBucket(event);
  // @ts-ignore
  const userId = user.id;
  const params = getRouterParams(event);
  const { name, type } = await readBody(event);
  if (!name) {
    throw createError({
      message: tError(event, "create.nameRequired"),
      status: 400,
    });
  }
  const parent = await getParent(bucket.name, params.id);
  const fullPath = cleanPath(`${parent.path}/${name}`);
  // does file exist?
  const file = await getFile(bucket.name, fullPath);
  if (file) {
    throw createError({
      message: tError(event, "errors.nameExists"),
      status: 400,
    });
  }
  if (type === "file") {
    const fileName = fullPath.split("/").pop();
    if (!fileName) {
      throw createError({
        message: tError(event, "errors.invalidPath"),
        status: 400,
      });
    }
    const splitName = fileName.split(".");
    // If there's no extension (no dot or the dot is at the beginning)
    if (splitName.length < 2) {
      throw createError({
        message: tError(event, "create.needExtension"),
        status: 400,
      });
    }
    const ext = splitName.pop() as keyof typeof validTextFiles;
    // Now check if it's a valid extension
    if (!Object.keys(validTextFiles).includes(ext)) {
      throw createError({
        message: tError(event, "errors.badExtension"),
        status: 400,
      });
    }
    const contentType = validTextFiles[ext];
    const emptyFile = new Blob([""], { type: contentType });
    await getDriver().put(fullPath, await emptyFile.arrayBuffer(), {
      contentType,
      size: 0,
    });
    const created = await insertUpdateFile(bucket.name, parent.id, {
      name: fileName,
      fullPath,
      contentType: contentType,
      size: 0,
      userId,
    });
    await recordFileEvent({
      op: "put",
      source: "web:api",
      bucketName: bucket.name,
      path: created.objectPath,
      version: `${created.id}:${new Date(created.updatedAt).getTime()}`,
      fileId: created.id,
      size: 0,
      userId,
    });
    return created;
  } else {
    const ensured = await ensurePath(bucket.name, fullPath, userId);
    const folder = await fileRepository.getByPath(bucket.name, fullPath);
    await recordFileEvent({
      op: "mkdir",
      source: "web:api",
      bucketName: bucket.name,
      path: fullPath,
      version: folder ? `${folder.id}:${folder.updatedAt}` : Date.now(),
      fileId: folder?.id || null,
      userId,
    });
    return ensured;
  }
});
