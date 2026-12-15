import { withFileEventOutbox } from "../../utils/file-event-outbox";

export default defineEventHandler(async (event) => {
  const { bucket } = await verifyBucket(event);
  const body = await readBody(event);
  if (!body.file) {
    throw createError({ status: 400, message: "Invalid Request" });
  }
  const source = await ensureFile(bucket.name, body.file.id);
  return withFileEventOutbox("web:api", () => copyFileItem(bucket.name, body.file.id, body.name), { copyFrom: source.objectPath });
});
