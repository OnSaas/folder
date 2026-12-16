import { fileRepository } from "../../repositories/file";
import { cloudflareEnv } from "../../sync/runtime";
import { ensureOwnerAndBucket } from "../../utils/owner";
import { isHiddenUserPath } from "../../utils/state-folder";

type Listing = {
  list(options: { prefix: string; cursor?: string; limit: number }): Promise<{
    objects: { key: string; size: number }[];
    truncated: boolean;
    cursor?: string;
  }>;
  head(key: string): Promise<{ size: number } | null>;
};

export default defineEventHandler(async (event) => {
  const { user, bucket } = await ensureOwnerAndBucket();
  const blob = cloudflareEnv()?.BLOB as Listing | undefined;
  if (!blob?.list || !blob.head) throw createError({ status: 503, message: "对象一致性检查需要 R2 绑定" });
  const query = getQuery(event);
  const limit = 50;
  if (query.phase === "index") {
    const after = String(query.cursor || "");
    const rows = (await fileRepository.listByUser(user.id))
      .filter(row => row.bucketName === bucket.name && row.type !== "folder" && row.id > after)
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const page = rows.slice(0, limit);
    const findings = await Promise.all(page.map(async row => {
      if (row.deletedAt && !row.trashKey) return { path: row.path, issue: "trash_key_missing" };
      const object = await blob.head(row.deletedAt ? row.trashKey! : row.path);
      if (!object) return { path: row.path, issue: row.deletedAt ? "trash_object_missing" : "object_missing" };
      if (object.size !== row.size) return { path: row.path, issue: "size_mismatch", indexed: row.size, actual: object.size };
      return null;
    }));
    return { phase: "index", findings: findings.filter(Boolean), nextCursor: rows.length > limit ? page.at(-1)?.id : undefined };
  }
  const phase = query.phase === "trash" ? "trash" : "objects";
  const prefix = phase === "trash" ? `.trash/${bucket.name}/` : `${bucket.name}/`;
  const page = await blob.list({ prefix, cursor: query.cursor ? String(query.cursor) : undefined, limit });
  const trashKeys = phase === "trash" ? new Set((await fileRepository.listByUser(user.id))
    .filter(row => row.bucketName === bucket.name && row.deletedAt).map(row => row.trashKey)) : null;
  const findings = await Promise.all(page.objects.filter(object =>
    !object.key.startsWith(".folder/") && !isHiddenUserPath(bucket.name, object.key)
  ).map(async object => {
    const row = trashKeys ? null : await fileRepository.getByPath(bucket.name, object.key);
    if (trashKeys ? !trashKeys.has(object.key) : !row || row.deletedAt || row.type === "folder") {
      return { path: object.key, issue: "unindexed_object" };
    }
    return null;
  }));
  return { phase, findings: findings.filter(Boolean), nextCursor: page.truncated ? page.cursor : undefined };
});
