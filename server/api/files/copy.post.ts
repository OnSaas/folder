import { recordFileEvent } from "~~/server/utils/file-events";

export default defineEventHandler(async (event) => {
  const { bucket, user } = await verifyBucket(event);
  const body = await readBody(event);
  if (!body.file) {
    throw createError({ status: 400, message: "Invalid Request" });
  }
  const source = await ensureFile(bucket.name, body.file.id);
  const created = await copyFileItem(bucket.name, body.file.id, body.name);
  await recordFileEvent({
    op: "copy",
    source: "web:api",
    bucketName: bucket.name,
    path: created.objectPath,
    version: `${created.id}:${new Date(created.updatedAt).getTime()}`,
    previousPath: source.objectPath,
    fileId: created.id,
    size: created.size,
    userId: user.id,
  });
  return created;
});
