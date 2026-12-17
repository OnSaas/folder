import { searchFiles } from "~~/server/utils/db";
import { backgroundTask } from "~~/server/utils/background";
import { verifyBucket } from "~~/server/utils/permission";

export default defineEventHandler(async (event) => {
  const { bucket } = await verifyBucket(event);
  const { q, limit } = getQuery(event);
  if (typeof q !== "string") return [];
  return await searchFiles(bucket.name, q, typeof limit === "string" ? Number(limit) : undefined, bucket.userId, backgroundTask(event));
});
