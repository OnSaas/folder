import { deleteFiles } from "~~/server/utils/db";
import { verifyBucket } from "~~/server/utils/permission";
import { recordFileEvent } from "~~/server/utils/file-events";
import { fileRepository } from "~~/server/repositories/file";

export default defineEventHandler(async (event) => {
  const { bucket, user } = await verifyBucket(event);
  const files = await readBody(event);
  const records = await fileRepository.getMany(files);
  const response = await deleteFiles(bucket.name, files);
  if (response.success) {
    const deletedAt = Date.now();
    for (const record of records) {
      if (record.deletedAt) continue;
      await recordFileEvent({
        op: "delete",
        source: "web:api",
        bucketName: bucket.name,
        path: record.path,
        version: `${record.id}:${deletedAt}`,
        fileId: record.id,
        userId: user.id,
      });
    }
    return {
      status: "success",
    };
  }
});
