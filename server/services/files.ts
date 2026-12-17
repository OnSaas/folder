import { copyBlob } from "../utils/blob";
import type { FileRecord } from "../storage/types";
import { assertCopiedContent, hashTransferBody } from "../utils/copy-verification";
import { getDriver, R2Driver } from "../storage/drivers";
import type { ObjectMeta } from "../storage/drivers/types";
import { fileRepository } from "../repositories/file";
import { getBlobBinding } from "../sync/runtime";
import { insertWriteLog, listRecoverableWrites, updateWriteLog } from "../sync/r2-journal";
import { ensurePath, insertUpdateFile } from "../utils/db";
import { recordFileEvent, type FileEventOp } from "../utils/file-events";

type SystemWrite = {
  bucketName: string;
  path: string;
  userId: string;
  id: string;
  source: string;
  activityOnly?: boolean;
  op?: FileEventOp;
  createOnly?: boolean;
};

type WrittenObject = SystemWrite & { target: ObjectMeta; digest?: string; backup?: string; journalId?: string; previous?: ObjectMeta };

function sameVersion(first: ObjectMeta, second: ObjectMeta) {
  return Boolean(first.etag && second.etag && first.etag === second.etag &&
    first.updatedAt === second.updatedAt && first.size === second.size);
}

async function commitIndexAndEvent(write: WrittenObject) {
  const { bucketName, path, userId, target } = write;
  const bucket = getBlobBinding();
  if (bucket) {
    const current = await getDriver().head(path);
    if (!current || !sameVersion(current, target)) throw new Error("目标已变化，需人工处理");
  }
  const existing = await fileRepository.getByPath(bucketName, path);
  if (existing && (existing.userId !== userId || existing.deletedAt || existing.type === "folder")) {
    throw new Error("目标索引已变化，需人工处理");
  }
  const parent = await ensurePath(bucketName, path, userId, true);
  const saved = await insertUpdateFile(bucketName, parent.id, {
    fullPath: path, size: target.size, contentType: target.contentType || "application/octet-stream", userId,
  });
  await recordFileEvent({
    op: write.op ?? "copy", source: write.source, bucketName, path, fileId: saved.id, size: target.size,
    userId, version: write.id, activityOnly: write.activityOnly,
  });
  if (bucket) await updateWriteLog(bucket, write.journalId ?? write.id, { stage: "completed", payload: JSON.stringify(write) });
  return saved;
}

export async function prepareSystemWrite(write: SystemWrite, assertLease?: () => Promise<void>) {
  const { bucketName, path, userId, id } = write;
  const existing = await fileRepository.getByPath(bucketName, path);
  if (existing && (existing.userId !== userId || existing.deletedAt || existing.type === "folder")) {
    throw new Error("目标与现有文件夹或索引冲突");
  }
  await ensurePath(bucketName, path, userId, true);
  const bucket = getBlobBinding();
  const driver = getDriver();
  const old = bucket ? await driver.get(path) : null;
  if (write.createOnly && old) {
    await old.body.cancel();
    throw createError({ status: 409, message: "A file already exists at the target path" });
  }
  const journalId = crypto.randomUUID();
  const backup = old ? `.trash/.system-overwrites/${id}/${journalId}` : undefined;
  if (bucket) await insertWriteLog(bucket, {
    id: journalId, bucketName, path, stage: "prepared",
    payload: JSON.stringify({ ...write, journalId, backup, previous: old?.meta }),
    updatedAt: Date.now(),
  });
  if (old && backup) {
    const source = hashTransferBody(old.body);
    const saved = await driver.put(backup, source.stream, {
      size: old.meta.size, contentType: old.meta.contentType,
    });
    if (saved.size !== old.meta.size) throw new Error("旧版本副本大小不匹配");
    await assertCopiedContent(driver, saved, source.digest());
    const current = await driver.head(path);
    if (!current || !sameVersion(current, old.meta)) throw new Error("目标已变化，需人工处理");
  }
  return {
    async put(body: Parameters<R2Driver["put"]>[1], options: Parameters<R2Driver["put"]>[2]) {
      await assertLease?.();
      if (bucket && driver instanceof R2Driver) return driver.put(path, body, options, old?.meta ?? null);
      return driver.put(path, body, options);
    },
    async commit(target: ObjectMeta, digest: string) {
      const written = { ...write, target, digest, backup, journalId, previous: old?.meta };
      await setWriteStage(written, "object_written");
      return verifyAndCommit(written, assertLease);
    },
  };
}

async function setWriteStage(write: WrittenObject, stage: "object_written" | "verified") {
  const bucket = getBlobBinding();
  if (bucket) await updateWriteLog(bucket, write.journalId ?? write.id, { stage, payload: JSON.stringify(write) });
}

async function verifyAndCommit(write: WrittenObject, assertLease?: () => Promise<void>) {
  const driver = getDriver();
  if (write.digest) await assertCopiedContent(driver, write.target, write.digest);
  await setWriteStage(write, "verified");
  await assertLease?.();
  return commitIndexAndEvent(write);
}

export async function recoverVerifiedSystemWrites() {
  const bucket = getBlobBinding();
  if (!bucket) return;
  const rows = await listRecoverableWrites(bucket, Date.now() - 60_000, 10);
  for (const row of rows) {
    const write = JSON.parse(row.payload) as WrittenObject;
    try {
      const current = await getDriver().head(write.path);
      if (current && sameVersion(current, write.target)) {
        await verifyAndCommit(write);
      } else {
        await updateWriteLog(bucket, write.journalId ?? row.id, { stage: "conflict" });
      }
    } catch (error) {
      await updateWriteLog(bucket, write.journalId ?? row.id, { updatedAt: Date.now() });
      console.warn("System write recovery delayed", write.id, error instanceof Error ? error.name : "error");
    }
  }
}

export async function copySystemNode(
  bucketName: string,
  file: FileRecord,
  destFullPath: string,
  userId: string
) {
  if (file.type === "folder") {
    await ensurePath(bucketName, destFullPath, userId);
    const children = await fileRepository.listChildren(bucketName, file.id);
    for (const child of children.filter((c) => !c.deletedAt)) {
      await copySystemNode(bucketName, child, `${destFullPath}/${child.name}`, userId);
    }
    return;
  }
  await copyBlob(file.path, destFullPath);
  await insertUpdateFile(bucketName, "root", {
    fullPath: destFullPath,
    contentType: file.contentType,
    size: file.size,
    userId,
  });
}
