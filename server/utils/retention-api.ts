import type { H3Event } from "h3";
import { RetentionError } from "./retention";
import { verifyBucket } from "./permission";
import { tError } from "./i18n";

export async function retentionApi<T>(event: H3Event, operation: (bucket: Awaited<ReturnType<typeof verifyBucket>>["bucket"]) => Promise<T>) {
  const { bucket } = await verifyBucket(event);
  setResponseHeader(event, "Cache-Control", "no-store");
  try {
    return await operation(bucket);
  } catch (error) {
    if (error instanceof RetentionError) {
      throw createError({ status: error.status, message: tError(event, `retention.${error.key}`) });
    }
    console.error("Retention request failed", { bucket: bucket.name, error });
    throw error;
  }
}
