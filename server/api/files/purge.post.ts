import { purgeTrashed } from "../../utils/db";
import { verifyBucket } from "../../utils/permission";

export default defineEventHandler(async (event) => {
  const { bucket, user } = await verifyBucket(event);
  const body = await readBody(event);
  const all = body?.all === true;
  const ids = Array.isArray(body?.ids) ? body.ids.map((id: unknown) => String(id)).filter(Boolean) : [];
  if (!all && !ids.length) {
    throw createError({ status: 400, message: "Choose items to delete" });
  }
  const response = await purgeTrashed(bucket.name, user.id, all ? "all" : ids);
  if (response.success) return { status: "success", deleted: response.deleted };
});
