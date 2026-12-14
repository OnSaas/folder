import { recordFileEvent } from "~~/server/utils/file-events";
import { fileRepository } from "~~/server/repositories/file";

export default defineEventHandler(async (event) => {
  const { bucket, user } = await verifyBucket(event);
  const body = await readBody(event);
  if (!body.file || !body.name) {
    throw createError({ status: 400, message: "Invalid Request" });
  }
  const source = await ensureFile(bucket.name, body.file.id);
  const result = await renameFile(bucket.name, body.file.id, body.name);
  if (result.success) {
    const renamed = await fileRepository.get(body.file.id);
    if (renamed) {
      await recordFileEvent({
        op: "rename",
        source: "web:api",
        bucketName: bucket.name,
        path: renamed.path,
        version: `${renamed.id}:${renamed.updatedAt}`,
        previousPath: source.objectPath,
        fileId: renamed.id,
        userId: user.id,
      });
    }
  }
  return { status: result.success ? "success" : "error" };
});
