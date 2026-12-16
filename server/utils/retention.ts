import { validRetentionCount, type RetentionItem, type RetentionResult, type RetentionRule } from "../../shared/utils/retention";
import { fileRepository } from "../repositories/file";
import { getDriver } from "../storage/drivers";
import { getJson, setJson } from "../storage/kv";
import type { FileRecord } from "../storage/types";
import { getD1Binding } from "../sync/runtime";
import { moveRecordsToTrash } from "./db";
import { recordFileEvent } from "./file-events";
import { withFileMutationLock } from "./file-mutation-lock";
import { toDisplayPath, toObjectPath } from "./namespace";

type Scope = { name: string; userId: string };
type StoredRule = Omit<RetentionRule, "path" | "available">;
type RuleTarget = { folderId: string; path?: string; storageId?: string };

export class RetentionError extends Error {
  constructor(public status: number, public key: string) { super(key); }
}

const ruleKey = "settings:retention-rules";
const readRules = async () => await getJson<Record<string, StoredRule[]>>(ruleKey) ?? {};
const scopeKey = ({ name, userId }: Scope) => JSON.stringify([userId, name]);

async function folderById(scope: Scope, id: string) {
  const file = await fileRepository.get(id);
  if (!file || file.bucketName !== scope.name || file.userId !== scope.userId ||
      file.type !== "folder" || (file.storageId && file.storageId !== "primary")) return null;
  return file;
}

async function liveFolder(scope: Scope, folder: FileRecord) {
  let current = folder;
  const seen = new Set<string>();
  while (true) {
    if (current.deletedAt || seen.has(current.id) ||
        (await fileRepository.getByPath(scope.name, current.path))?.id !== current.id) return false;
    if (current.parentId === "root") return true;
    seen.add(current.id);
    const parent = await folderById(scope, current.parentId);
    if (!parent || !current.path.startsWith(parent.path + "/")) return false;
    current = parent;
  }
}

function assertTarget(target: RuleTarget) {
  if (target.storageId !== undefined && target.storageId !== "primary") {
    throw new RetentionError(400, "mount");
  }
  if (target.folderId === "root" || target.path === "" || target.path === "/") {
    throw new RetentionError(400, "root");
  }
  if (typeof target.folderId !== "string" || !target.folderId ||
      (target.path !== undefined && (typeof target.path !== "string" ||
        target.path.split("/").some(part => !part || part === "." || part === "..") ||
        /[\\\u0000-\u001f]/.test(target.path)))) {
    throw new RetentionError(400, "invalidPath");
  }
}

async function requireFolder(scope: Scope, target: RuleTarget) {
  assertTarget(target);
  const folder = await folderById(scope, target.folderId);
  if (!folder || (target.path !== undefined && toObjectPath(scope.name, target.path) !== folder.path) ||
      !await liveFolder(scope, folder)) throw new RetentionError(404, "unavailable");
  return folder;
}

export async function listRetentionRules(scope: Scope): Promise<RetentionRule[]> {
  const rules = (await readRules())[scopeKey(scope)] ?? [];
  return Promise.all(rules.map(async (rule) => {
    const folder = await folderById(scope, rule.folderId);
    return {
      ...rule,
      path: folder ? toDisplayPath(scope.name, folder.path) : "",
      available: Boolean(folder && await liveFolder(scope, folder)),
    };
  }));
}

export async function changeRetentionRule(
  scope: Scope, target: RuleTarget, change: { keep: unknown; enabled: unknown } | null,
) {
  return withFileMutationLock(scope.name, () => withFileMutationLock(ruleKey, async () => {
    assertTarget(target);
    if (change) {
      if (!validRetentionCount(change.keep) || typeof change.enabled !== "boolean") {
        throw new RetentionError(400, "invalidCount");
      }
      await requireFolder(scope, target);
    }
    const key = scopeKey(scope);
    const all = await readRules();
    const rules = all[key] ?? [];
    const previous = rules.find(rule => rule.folderId === target.folderId);
    if (!change && !previous) return;
    all[key] = rules.filter(rule => rule.folderId !== target.folderId);
    if (change) all[key].push({
      folderId: target.folderId,
      keep: change.keep as number,
      enabled: change.enabled as boolean,
      lastRun: previous?.lastRun,
    });
    await setJson(ruleKey, all);
  }));
}

function summarize(file: FileRecord): RetentionItem {
  return { id: file.id, name: file.name, size: file.size, updatedAt: file.updatedAt };
}

async function plan(scope: Scope, folder: FileRecord, keep: number) {
  const files = (await fileRepository.listChildren(scope.name, folder.id)).filter(file =>
    !file.deletedAt && file.type !== "folder" && file.parentId === folder.id &&
    file.bucketName === scope.name && file.userId === scope.userId &&
    (!file.storageId || file.storageId === "primary") &&
    file.path === `${folder.path}/${file.name}`
  );
  files.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : Number(a.id > b.id)));
  return { kept: Math.min(files.length, keep), overflow: files.slice(keep) };
}

export async function previewRetention(scope: Scope, target: RuleTarget, keep?: unknown): Promise<RetentionResult> {
  const folder = await requireFolder(scope, target);
  const count = keep === undefined
    ? (await readRules())[scopeKey(scope)]?.find(rule => rule.folderId === folder.id)?.keep
    : keep;
  if (!validRetentionCount(count)) throw new RetentionError(400, "invalidCount");
  const { kept, overflow } = await plan(scope, folder, count);
  return { kept, items: overflow.map(summarize), count: overflow.length, failed: 0 };
}

async function runRetention(scope: Scope, target: RuleTarget, source: string): Promise<RetentionResult> {
  const empty = { kept: 0, items: [], count: 0, failed: 0 };
  const automatic = source !== "manual";
  if (automatic && target.folderId === "root") return empty;
  assertTarget(target);
  const key = scopeKey(scope);
  const rule = (await readRules())[key]?.find(rule => rule.folderId === target.folderId);
  if (!rule?.enabled) {
    if (automatic) return empty;
    throw new RetentionError(409, "disabled");
  }
  if (!validRetentionCount(rule.keep)) throw new RetentionError(400, "invalidCount");
  const folder = await requireFolder(scope, target);
  const { kept, overflow } = await plan(scope, folder, rule.keep);
  if (!overflow.length) return { ...empty, kept };
  const result = await moveRecordsToTrash(scope.name, overflow, {
    retention: true,
    async eligible(file) {
      const current = await fileRepository.getByPath(scope.name, file.path);
      return current?.id === file.id && current.updatedAt === file.updatedAt &&
        await liveFolder(scope, folder) && Boolean(await getDriver().head(file.path));
    },
  });
  const movedIds = new Set(result.moved.map(file => file.id));
  const resultJson = {
    kept, items: overflow.filter(file => movedIds.has(file.id)).map(summarize),
    count: result.moved.length, failed: result.failed.length,
  };
  for (const file of result.moved) {
    const detail = { source, bucket: scope.name, folderId: folder.id, fileId: file.id, trashKey: file.trashKey };
    console.info("Retention moved file to trash", detail);
    try {
      if (getD1Binding()) await recordFileEvent({
        op: "delete", source: `retention:${source}`, bucketName: scope.name, path: file.path,
        version: `${file.id}:${file.deletedAt}`, fileId: file.id, size: file.size, userId: file.userId,
        activityOnly: true,
      });
    } catch (error) {
      console.error("Retention activity write failed", { ...detail, error });
    }
  }
  for (const { file, error } of result.failed) {
    console.error("Retention trash move failed", { source, bucket: scope.name, folderId: folder.id, fileId: file.id, error });
  }
  try {
    await withFileMutationLock(ruleKey, async () => {
      const all = await readRules();
      const current = all[key]?.find(entry => entry.folderId === folder.id);
      if (!current) return;
      current.lastRun = { at: Date.now(), count: resultJson.count, failed: resultJson.failed };
      await setJson(ruleKey, all);
    });
  } catch (error) {
    console.error("Retention summary write failed", { source, bucket: scope.name, folderId: folder.id, error });
  }
  return resultJson;
}

export async function executeRetention(scope: Scope, target: RuleTarget) {
  return withFileMutationLock(scope.name, () => runRetention(scope, target, "manual"));
}

// Called inside the same mutation lock that protects upload completion.
export async function retentionAfterUpload(scope: Scope, folderId: string, source: "web" | "dav") {
  try {
    await runRetention(scope, { folderId }, source);
  } catch (error) {
    console.error("Retention after upload failed", { source, bucket: scope.name, folderId, error });
  }
}
