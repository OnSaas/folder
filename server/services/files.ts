import { assertCopiedContent, hashTransferBody } from "../utils/copy-verification";
import { getDriver, R2Driver } from "../storage/drivers";
import type { ObjectMeta } from "../storage/drivers/types";
import { fileRepository } from "../repositories/file";
import { getD1Binding } from "../sync/runtime";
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
  const db = getD1Binding();
  if (db) {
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
  if (db) await db.prepare("UPDATE system_write_log SET stage = 'completed', updated_at = ? WHERE id = ?")
    .bind(Date.now(), write.journalId ?? write.id).run();
  return saved;
}

export async function prepareSystemWrite(write: SystemWrite, assertLease?: () => Promise<void>) {
  const { bucketName, path, userId, id } = write;
  const existing = await fileRepository.getByPath(bucketName, path);
  if (existing && (existing.userId !== userId || existing.deletedAt || existing.type === "folder")) {
    throw new Error("目标与现有文件夹或索引冲突");
  }
  await ensurePath(bucketName, path, userId, true);
  const db = getD1Binding();
  const driver = getDriver();
  const old = db ? await driver.get(path) : null;
  if (write.createOnly && old) {
    await old.body.cancel();
    throw createError({ status: 409, message: "A file already exists at the target path" });
  }
  const journalId = crypto.randomUUID();
  const backup = old ? `.trash/.system-overwrites/${id}/${journalId}` : undefined;
  if (db) await db.prepare(`INSERT INTO system_write_log (id, bucket_name, path, stage, payload, updated_at)
    VALUES (?, ?, ?, 'prepared', ?, ?)`)
    .bind(journalId, bucketName, path, JSON.stringify({ ...write, journalId, backup, previous: old?.meta }), Date.now()).run();
  if (old && backup) {
    const source = hashTransferBody(old.body);
    const saved = await driver.put(backup, source.stream, {
      size: old.meta.size, contentType: old.meta.contentType,
    });
    if (saved.size !== old.meta.size) throw new Error("旧版本备份大小不匹配");
    await assertCopiedContent(driver, saved, source.digest());
    const current = await driver.head(path);
    if (!current || !sameVersion(current, old.meta)) throw new Error("目标已变化，需人工处理");
  }
  return {
    async put(body: Parameters<R2Driver["put"]>[1], options: Parameters<R2Driver["put"]>[2]) {
      await assertLease?.();
      if (db && driver instanceof R2Driver) return driver.put(path, body, options, old?.meta ?? null);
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
  const db = getD1Binding();
  if (db) await db.prepare("UPDATE system_write_log SET stage = ?, payload = ?, updated_at = ? WHERE id = ?")
    .bind(stage, JSON.stringify(write), Date.now(), write.journalId ?? write.id).run();
}

async function verifyAndCommit(write: WrittenObject, assertLease?: () => Promise<void>) {
  const driver = getDriver();
  if (write.digest) await assertCopiedContent(driver, write.target, write.digest);
  await setWriteStage(write, "verified");
  await assertLease?.();
  return commitIndexAndEvent(write);
}

export async function recoverVerifiedSystemWrites() {
  const db = getD1Binding();
  if (!db) return;
  const result = await db.prepare(`SELECT payload FROM system_write_log
    WHERE stage IN ('object_written', 'verified') AND updated_at <= ? ORDER BY updated_at LIMIT 10`)
    .bind(Date.now() - 60_000).all<{ payload: string }>();
  for (const row of result.results ?? []) {
    const write = JSON.parse(row.payload) as WrittenObject;
    try {
      const current = await getDriver().head(write.path);
      if (current && sameVersion(current, write.target)) {
        await verifyAndCommit(write);
      } else {
        await db.prepare("UPDATE system_write_log SET stage = 'conflict', updated_at = ? WHERE id = ?")
          .bind(Date.now(), write.journalId ?? write.id).run();
      }
    } catch (error) {
      await db.prepare("UPDATE system_write_log SET updated_at = ? WHERE id = ?")
        .bind(Date.now(), write.journalId ?? write.id).run();
      console.warn("System write recovery delayed", write.id, error instanceof Error ? error.name : "error");
    }
  }
}
