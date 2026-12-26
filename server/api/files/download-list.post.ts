import { verifyBucket } from "../../utils/permission";
import { expandDownloads, validDownloadIds } from "../../utils/download-list";
import { getBlobBinding } from "../../sync/runtime";
import { indexKey, readFileIndex } from "../../storage/file-index";

export default defineEventHandler(async (event) => {
  const { bucket } = await verifyBucket(event);
  const ids = (await readBody(event))?.ids;
  if (!validDownloadIds(ids)) throw createError({ status: 400, message: "Expected 1 to 1000 file or folder IDs" });
  const blob = getBlobBinding();
  if (!blob) throw createError({ status: 503, message: "File index unavailable" });
  const index = await readFileIndex(blob);
  setHeader(event, "Cache-Control", "no-store");
  return expandDownloads(bucket.name, ids, index.byId, id => index.children.get(indexKey(bucket.name, id)) ?? []);
});
