import { getBlobBinding } from "../../sync/runtime";
import { readFileIndex } from "../../storage/file-index";
import { toApiFile } from "../../utils/db";
import { tError } from "../../utils/i18n";
import { verifyBucket } from "../../utils/permission";
import { resolveSystemFileLocation } from "../../utils/system-file-location";

export default defineEventHandler(async (event) => {
  const { bucket, user } = await verifyBucket(event);
  setResponseHeader(event, "Cache-Control", "private, no-store");
  const { path, legacy } = getQuery(event);
  const blob = getBlobBinding();
  if (!blob) throw createError({ status: 503, message: tError(event, "errors.generic") });
  const result = typeof path === "string" && resolveSystemFileLocation(
    await readFileIndex(blob, true), bucket.name, user.id, path, legacy === "1",
  );
  if (!result) throw createError({ status: 404, message: tError(event, "errors.fileNotFound") });
  return "redirect" in result ? result : { file: toApiFile(result.record) };
});
