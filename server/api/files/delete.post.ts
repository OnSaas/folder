import { withFileMutationLock } from "../../utils/file-mutation-lock";
import { deleteFiles } from "../../utils/db";
import { verifyBucket } from "../../utils/permission";
import { withFileEventOutbox } from "../../utils/file-event-outbox";

export default defineEventHandler(async (event) => {
  const { bucket } = await verifyBucket(event);
  const files = await readBody(event);
  const response = await withFileMutationLock(bucket.name, () => withFileEventOutbox("web:api", () => deleteFiles(bucket.name, files)));
  if (response.success) return { status: "success" };
});
