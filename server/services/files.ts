import { getDriver } from "../storage/drivers";
import type { ObjectMeta } from "../storage/drivers/types";
import { fileRepository } from "../repositories/file";
import { getD1Binding } from "../sync/runtime";
import { ensurePath, insertUpdateFile } from "../utils/db";
import { recordFileEvent } from "../utils/file-events";

type SystemWrite = {
  bucketName: string;
  path: string;
  userId: string;
  id: string;
  source: string;
  activityOnly?: boolean;
};

type VerifiedWrite = SystemWrite & { target: ObjectMeta };

function sameVersion(first: ObjectMeta, second: ObjectMeta) {
  return Boolean(first.etag && second.etag && first.etag === second.etag &&
    first.updatedAt === second.updatedAt && first.size === second.size);
}

async function commitIndexAndEvent(write: VerifiedWrite) {
  const { bucketName, path, userId, target } = write;
  const db = getD1Binding();
  const existing = await fileRepository.getByPath(bucketName, path);
  if (existing && (existing.userId !== userId || existing.deletedAt || existing.type === "folder")) {
    throw new Error("目标索引已变化，需人工处理");
  }
  const parent = await ensurePath(bucketName, path, userId, true);
  const saved = await insertUpdateFile(bucketName, parent.id, {
    fullPath: path, size: target.size, contentType: target.contentType || "application/octet-stream", userId,
  });
  await recordFileEvent({
    op: "copy", source: write.source, bucketName, path, fileId: saved.id,
    userId, version: write.id, activityOnly: write.activityOnly,
  });
  if (db) await db.prepare("UPDATE system_write_log SET stage = 'completed', updated_at = ? WHERE id = ?")
    .bind(Date.now(), write.id).run();
}

export async function prepareSystemWrite(write: SystemWrite) {
  const { bucketName, path, userId, id } = write;
  const existing = await fileRepository.getByPath(bucketName, path);
  if (existing && (existing.userId !== userId || existing.deletedAt || existing.type === "folder")) {
    throw new Error("目标与现有文件夹或索引冲突");
  }
  await ensurePath(bucketName, path, userId, true);
  const db = getD1Binding();
  if (db) await db.prepare(`INSERT INTO system_write_log (id, bucket_name, path, stage, updated_at)
    VALUES (?, ?, ?, 'prepared', ?) ON CONFLICT(id) DO NOTHING`)
    .bind(id, bucketName, path, Date.now()).run();
  return async (target: ObjectMeta) => {
    const verified = { ...write, target };
    if (db) await db.prepare("UPDATE system_write_log SET stage = 'verified', payload = ?, updated_at = ? WHERE id = ?")
      .bind(JSON.stringify(verified), Date.now(), id).run();
    await commitIndexAndEvent(verified);
  };
}

export async function recoverVerifiedSystemWrites() {
  const db = getD1Binding();
  if (!db) return;
  const result = await db.prepare(`SELECT payload FROM system_write_log
    WHERE stage = 'verified' ORDER BY updated_at LIMIT 10`).all<{ payload: string }>();
  for (const row of result.results ?? []) {
    const write = JSON.parse(row.payload) as VerifiedWrite;
    try {
      const current = await getDriver().head(write.path);
      if (current && sameVersion(current, write.target)) {
        await commitIndexAndEvent(write);
      } else {
        await db.prepare("UPDATE system_write_log SET stage = 'conflict', updated_at = ? WHERE id = ?")
          .bind(Date.now(), write.id).run();
      }
    } catch (error) {
      await db.prepare("UPDATE system_write_log SET updated_at = ? WHERE id = ?")
        .bind(Date.now(), write.id).run();
      console.warn("System write recovery delayed", write.id, error instanceof Error ? error.name : "error");
    }
  }
}
