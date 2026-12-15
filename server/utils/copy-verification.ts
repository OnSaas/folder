import { createHash } from "node:crypto";
import type { ObjectMeta, StorageDriver } from "../storage/drivers/types";

export function hashTransferBody(body: ReadableStream<Uint8Array>) {
  const hash = createHash("sha256");
  let finished = false;
  const stream = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      hash.update(chunk);
      controller.enqueue(chunk);
    },
    flush() {
      finished = true;
    },
  }));
  return {
    stream,
    digest() {
      if (!finished) throw new Error("Source stream ended before verification");
      return hash.digest("hex");
    },
  };
}

export async function assertCopiedContent(driver: StorageDriver, target: ObjectMeta, expected: string) {
  const object = await driver.get(target.path);
  if (!object) throw new Error("Target object missing during content verification");
  const hash = createHash("sha256");
  const reader = object.body.getReader();
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      hash.update(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (hash.digest("hex") !== expected) throw new Error("Target checksum mismatch");
  const latest = await driver.head(target.path);
  if (!latest || latest.size !== target.size ||
      (target.etag && latest.etag !== target.etag) ||
      (target.etag && latest.updatedAt !== target.updatedAt)) {
    throw new Error("目标已变化，需人工处理");
  }
}
