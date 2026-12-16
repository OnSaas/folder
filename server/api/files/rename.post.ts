import { withFileMutationLock } from "../../utils/file-mutation-lock";
import { withFileEventOutbox } from "../../utils/file-event-outbox";

export default defineEventHandler(async (event) => {
  const { bucket } = await verifyBucket(event);
  const body = await readBody(event);
  if (!body.file || !body.name) {
    throw createError({ status: 400, message: "Invalid Request" });
  }
  const result = await withFileMutationLock(bucket.name, () => withFileEventOutbox("web:api", () => renameFile(bucket.name, body.file.id, body.name)));
  return { status: result.success ? "success" : "error" };
});
