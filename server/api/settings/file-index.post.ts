import { getBlobBinding } from "../../sync/runtime";
import { withFileMutationLock } from "../../utils/file-mutation-lock";
import { reconcileFileIndex, requireIndexBucket } from "../../utils/index-maintenance";
import { verifyBucket } from "../../utils/permission";

export default defineEventHandler(async event => {
  const { bucket } = await verifyBucket(event);
  const binding = requireIndexBucket(getBlobBinding());
  const body = await readBody<{ mode?: unknown; confirmed?: boolean } | null>(event);
  const mode = body?.mode;
  if (mode !== "update" && (mode !== "rebuild" || body?.confirmed !== true)) {
    throw createError({ statusCode: 400, message: "Invalid index maintenance request" });
  }
  setResponseHeaders(event, {
    "content-type": "application/x-ndjson; charset=utf-8",
    "cache-control": "no-store",
  });
  const encoder = new TextEncoder();
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (message: object) => {
        if (!cancelled) controller.enqueue(encoder.encode(JSON.stringify(message) + "\n"));
      };
      send({ type: "queued" });
      try {
        const result = await withFileMutationLock(bucket.name, () => reconcileFileIndex(
          binding, bucket, mode, (scanned, attempt) => send({ type: "progress", scanned, attempt }),
        ));
        send({ type: "result", result });
      } catch (error) {
        const conflict = (error as { statusCode?: number })?.statusCode === 409;
        console.error("Index maintenance failed", error);
        send({ type: "error", conflict });
      } finally {
        if (!cancelled) controller.close();
      }
    },
    cancel() { cancelled = true; },
  });
  return sendStream(event, stream);
});
