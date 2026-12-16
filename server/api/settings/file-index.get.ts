import { getBlobBinding } from "../../sync/runtime";
import { fileIndexStatus, requireIndexBucket } from "../../utils/index-maintenance";
import { verifyBucket } from "../../utils/permission";

export default defineEventHandler(async event => {
  await verifyBucket(event);
  setResponseHeader(event, "Cache-Control", "no-store");
  return fileIndexStatus(requireIndexBucket(getBlobBinding()));
});
