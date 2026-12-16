import { withFileMutationLock } from "../../utils/file-mutation-lock";
import { withFileEventOutbox } from "../../utils/file-event-outbox";

export default defineEventHandler(async (event) => {
  const { bucket } = await verifyBucket(event);
  const body = await readBody(event);
  if (!body.file || !body.parentId) {
    throw createError({ status: 400, message: "Invalid Request" });
  }
  return withFileMutationLock(bucket.name, () => withFileEventOutbox("web:api", () => moveFile(bucket.name, body.file.id, body.parentId)));
});
