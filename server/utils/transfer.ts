import { assertCopiedContent, hashTransferBody } from "./copy-verification";
import type { ObjectMeta, StorageDriver } from "../storage/drivers/types";

export type TransferMode = "copy" | "move";

export const SOURCE_RETAINED = "需人工处理：已复制，无法按版本安全删除源文件";

export const TRANSFER_MAX_BYTES = 20 * 1024 * 1024;

export type TransferResult = {
  ok: true;
  mode: TransferMode;
  bytes: number;
  verified: boolean;
  sourceDeleted: boolean;
  warning?: string;
};

function httpError(status: number, message: string): Error {
  if (typeof createError === "function") {
    return createError({ status, message });
  }
  const err = new Error(message) as Error & { statusCode?: number };
  err.statusCode = status;
  return err;
}

export async function transferObject(
  src: StorageDriver,
  dst: StorageDriver,
  fromPath: string,
  toPath: string,
  mode: TransferMode = "copy",
  systemWrite?: {
    put(body: ReadableStream, options: { contentType?: string; size: number }): Promise<ObjectMeta>;
    commit(target: ObjectMeta, digest: string): Promise<void>;
  }
): Promise<TransferResult> {
  const got = await src.get(fromPath);
  if (!got) throw httpError(404, "Source file not found");
  if (got.meta.size > TRANSFER_MAX_BYTES) {
    throw httpError(413, "File too large for live transfer; use a sync job");
  }
  const source = hashTransferBody(got.body);
  const options = { contentType: got.meta.contentType, size: got.meta.size };
  const written = systemWrite
    ? await systemWrite.put(source.stream, options)
    : await dst.put(toPath, source.stream, options);
  const destMeta = systemWrite ? written : await dst.head(toPath);
  if (!destMeta) {
    throw new Error("Transfer verification failed: target object missing after copy");
  }
  if (destMeta.size !== got.meta.size) {
    throw new Error(
      `Transfer verification failed: size mismatch (source ${got.meta.size}, target ${destMeta.size})`
    );
  }
  const digest = source.digest();
  if (systemWrite) await systemWrite.commit(destMeta, digest);
  else await assertCopiedContent(dst, { ...destMeta, path: toPath }, digest);

  return {
    ok: true, mode, bytes: got.meta.size, verified: true, sourceDeleted: false,
    ...(mode === "move" ? { warning: SOURCE_RETAINED } : {}),
  };
}
