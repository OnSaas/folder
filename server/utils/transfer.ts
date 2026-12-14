import type { StorageDriver } from "../storage/drivers/types";

export type TransferMode = "copy" | "move";

export const TRANSFER_MAX_BYTES = 20 * 1024 * 1024;

export type TransferResult = {
  ok: true;
  mode: TransferMode;
  bytes: number;
  verified: boolean;
  sourceDeleted: boolean;
};

function httpError(status: number, message: string): Error {
  if (typeof createError === "function") {
    return createError({ status, message });
  }
  const err = new Error(message) as Error & { statusCode?: number };
  err.statusCode = status;
  return err;
}

// Cross-storage copy/move with source-safe semantics: the target is
// verified (size always; checksum when both drivers expose a comparable
// one) before the source is deleted. Any failure leaves the source intact.
export async function transferObject(
  src: StorageDriver,
  dst: StorageDriver,
  fromPath: string,
  toPath: string,
  mode: TransferMode = "copy"
): Promise<TransferResult> {
  const got = await src.get(fromPath);
  if (!got) throw httpError(404, "Source file not found");
  if (got.meta.size > TRANSFER_MAX_BYTES) {
    throw httpError(413, "File too large for live transfer; use a sync job");
  }
  await dst.put(toPath, got.body, {
    contentType: got.meta.contentType,
    size: got.meta.size,
  });

  const destMeta = await dst.head(toPath);
  if (!destMeta) {
    throw new Error("Transfer verification failed: target object missing after copy");
  }
  if (destMeta.size !== got.meta.size) {
    throw new Error(
      `Transfer verification failed: size mismatch (source ${got.meta.size}, target ${destMeta.size})`
    );
  }
  let verified = true;
  if (src.checksum && dst.checksum && src.type === dst.type) {
    const srcSum = await src.checksum(fromPath);
    const dstSum = await dst.checksum(toPath);
    if (srcSum && dstSum && srcSum !== dstSum) {
      throw new Error("Transfer verification failed: checksum mismatch");
    }
    verified = Boolean(srcSum && dstSum);
  }

  let sourceDeleted = false;
  if (mode === "move") {
    await src.delete(fromPath);
    sourceDeleted = true;
  }
  return { ok: true, mode, bytes: got.meta.size, verified, sourceDeleted };
}
