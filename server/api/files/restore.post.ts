import { withFileMutationLock } from "../../utils/file-mutation-lock";
import { withFileEventOutbox } from "../../utils/file-event-outbox";
import { restoreFiles } from "~~/server/utils/db";
import { verifyBucket } from "~~/server/utils/permission";

export default defineEventHandler(async (event) => {
  const { bucket } = await verifyBucket(event);
  const files = await readBody(event);
  const response = await withFileMutationLock(bucket.name, () => withFileEventOutbox("web:api", () => restoreFiles(bucket.name, files)));
  if (response.success) {
    return { status: "success", restored: response.restored };
  }
});
