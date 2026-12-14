import { recordFileEvent } from "~~/server/utils/file-events";
import { fileRepository } from "~~/server/repositories/file";

export default defineEventHandler(async (event) => {
  const { bucket, user } = await verifyBucket(event);
  const body = await readBody(event);
  if (!body.file || !body.parentId) {
    throw createError({ status: 400, message: "Invalid Request" });
  }
  const source = await ensureFile(bucket.name, body.file.id);
  const result = await moveFile(bucket.name, body.file.id, body.parentId);
  if (result?.success) {
    const moved = await fileRepository.get(body.file.id);
    if (moved) {
      await recordFileEvent({
        op: "move",
        source: "web:api",
        bucketName: bucket.name,
        path: moved.path,
        version: `${moved.id}:${moved.updatedAt}`,
        previousPath: source.objectPath,
        fileId: moved.id,
        userId: user.id,
      });
    }
  }
  return result;
});
