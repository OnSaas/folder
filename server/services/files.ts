import { copyNewBlob } from "../utils/blob";
import type { FileRecord } from "../storage/types";
import { assertCopiedContent, hashTransferBody } from "../utils/copy-verification";
import { getDriver, R2Driver } from "../storage/drivers";
import type { ObjectMeta } from "../storage/drivers/types";
import { fileRepository } from "../repositories/file";
import { getBlobBinding } from "../sync/runtime";
import { insertWriteLog, listRecoverableWrites, updateWriteLog } from "../sync/r2-journal";
import { ensurePath, insertUpdateFile } from "../utils/db";
import { cleanPath } from "../../shared/utils/helper";
import { ulid } from "ulidx";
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
    fullPath: path, size: target.size, etag: target.etag, contentType: target.contentType || "application/octet-stream", userId,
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

export function assertDisjointSystemPaths(source: FileRecord, destination: string, overwrite?: FileRecord | null) {
  const from = cleanPath(source.path);
  const to = cleanPath(destination);
  if (from === to || overwrite?.id === source.id ||
      (source.type === "folder" && to.startsWith(`${from}/`)) ||
      (overwrite?.type === "folder" && from.startsWith(`${to}/`))) {
    throw createError({ status: 409, message: "Source and destination overlap" });
  }
}

export async function planSystemCopy(bucketName: string, file: FileRecord, destFullPath: string, userId: string) {
  assertDisjointSystemPaths(file, destFullPath);
  const rows = await fileRepository.listByUser(userId);
  const root = rows.find(row => row.id === file.id && !row.deletedAt && row.bucketName === bucketName);
  if (!root || root.path !== file.path || root.updatedAt !== file.updatedAt) {
    throw createError({ status: 409, message: "Copy source changed" });
  }
  const children = new Map<string, FileRecord[]>();
  for (const row of rows) {
    if (row.deletedAt || row.bucketName !== bucketName) continue;
    const siblings = children.get(row.parentId) ?? [];
    siblings.push(row);
    children.set(row.parentId, siblings);
  }
  const seen = new Set([root.id]);
  const plan = [{ file: root, target: destFullPath }];
  for (const entry of plan) {
    if (entry.file.type !== "folder") continue;
    for (const child of children.get(entry.file.id) ?? []) {
      if (seen.has(child.id) || child.name !== child.path.split("/").at(-1) ||
          child.path !== `${entry.file.path}/${child.name}`) {
        throw createError({ status: 409, message: "Invalid copy source tree" });
      }
      seen.add(child.id);
      plan.push({ file: child, target: `${entry.target}/${child.name}` });
    }
  }
  return async () => {
    for (const { file: source, target } of plan) {
      const parent = await ensurePath(bucketName, target, userId, true);
      const copied = source.type === "folder" ? undefined : await copyNewBlob(source.path, target, source.etag);
      const now = Date.now();
      await fileRepository.create({
        ...source, id: ulid(), parentId: parent.id, path: target, name: target.split("/").at(-1)!,
        count: 0, preview: source.preview === source.path ? target : null,
        recoveredFromBody: false, etag: copied?.target.etag, createdAt: now, updatedAt: now,
      });
    }
  };
}

export async function copySystemNode(bucketName: string, file: FileRecord, destFullPath: string, userId: string) {
  const execute = await planSystemCopy(bucketName, file, destFullPath, userId);
  await execute();
}
