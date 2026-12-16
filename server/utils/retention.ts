import { validRetentionCount, type RetentionItem, type RetentionResult, type RetentionRule } from "../../shared/utils/retention";
import { cleanPath } from "../../shared/utils/helper";
import { fileRepository } from "../repositories/file";
import { getDriver } from "../storage/drivers";
import { keys } from "../storage/keys";
import { getJson, getList, setJson } from "../storage/kv";
import type { FileRecord } from "../storage/types";
import { getBlobBinding } from "../sync/runtime";
import { moveRecordsToTrash } from "./db";
import { recordFileEvent } from "./file-events";
import { withFileMutationLock } from "./file-mutation-lock";
import { toDisplayPath } from "./namespace";

type Scope = { name: string; userId: string };
type StoredRule = Omit<RetentionRule, "path" | "available" | "unavailableReason">;
type RuleTarget = { folderId: string; path?: string; storageId?: string };
type FolderTarget = { folder: FileRecord; display: string };

export class RetentionError extends Error {
  constructor(public status: number, public key: string) { super(key); }
}

const ruleKey = "settings:retention-rules";
const readRules = async () => await getJson<Record<string, StoredRule[]>>(ruleKey) ?? {};
const scopeKey = ({ name, userId }: Scope) => JSON.stringify([userId, name]);

function isFolderRecord(file: FileRecord) {
  if (file.type === "folder") return true;
  return !file.type && file.contentType === "folder";
}

function isPrimaryRecord(file: FileRecord) {
  return !file.storageId || file.storageId === "primary";
}

function displayPathOf(scope: Scope, path: unknown) {
  if (typeof path !== "string" || !path) return "";
  return cleanPath(toDisplayPath(scope.name, path));
}

function pathCandidates(scope: Scope, ...values: unknown[]) {
  const out = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string" || !value) continue;
    out.add(value);
    const display = displayPathOf(scope, value);
    if (!display) continue;
    out.add(display);
    out.add(`${scope.name}/${display}`);
    out.add(`/${display}`);
  }
  return [...out];
}

async function belongsToScope(scope: Scope, file: FileRecord) {
  const hasBucket = typeof file.bucketName === "string" && file.bucketName.length > 0;
  const hasUser = typeof file.userId === "string" && file.userId.length > 0;
  if (hasBucket && file.bucketName !== scope.name) return false;
  if (hasUser && file.userId !== scope.userId) return false;
  if (hasBucket || hasUser) return true;
  if (getBlobBinding()) return (await fileRepository.listByUser(scope.userId)).some(row => row.id === file.id);
  const ids = await getList(keys.userFiles(scope.userId));
  return ids.includes(file.id);
}

async function isEligibleFolder(scope: Scope, file: FileRecord) {
  return isFolderRecord(file) && isPrimaryRecord(file) && await belongsToScope(scope, file);
}

async function folderById(scope: Scope, id: string) {
  if (typeof id !== "string" || !id) return null;
  const file = await fileRepository.get(id);
  return file && await isEligibleFolder(scope, file) ? file : null;
}

async function livePathOwners(scope: Scope, ...paths: unknown[]) {
  const owners: FileRecord[] = [];
  for (const candidate of pathCandidates(scope, ...paths)) {
    const record = await fileRepository.getByPath(scope.name, candidate);
    if (record && !owners.some(entry => entry.id === record.id)) owners.push(record);
  }
  return owners;
}

async function folderAtDisplay(scope: Scope, display: string, excludeId?: string) {
  for (const owner of await livePathOwners(scope, display)) {
    if (owner.id === excludeId || owner.deletedAt) continue;
    if (!isFolderRecord(owner) || !isPrimaryRecord(owner) || !await belongsToScope(scope, owner)) continue;
    if (displayPathOf(scope, owner.path) !== display) continue;
    return owner;
  }
  return null;
}

async function resolveParent(scope: Scope, node: FileRecord, display: string) {
  const rawPid = node.parentId;
  const pid = rawPid == null ? "" : String(rawPid);
  if (pid) {
    const byId = await folderById(scope, pid);
    if (byId && byId.id !== node.id) return byId;
    const pidDisplay = displayPathOf(scope, pid);
    if (pidDisplay && pidDisplay !== display) {
      const byPath = await folderAtDisplay(scope, pidDisplay, node.id);
      if (byPath) return byPath;
    }
  }
  if (display.includes("/")) {
    const parentDisplay = display.split("/").slice(0, -1).join("/");
    if (parentDisplay) {
      const byPath = await folderAtDisplay(scope, parentDisplay, node.id);
      if (byPath) return byPath;
    }
  }
  return null;
}

async function resolveLiveFolder(scope: Scope, folder: FileRecord): Promise<string | null> {
  const seen = new Set<string>();
  const visit = async (node: FileRecord): Promise<{ id: string; display: string } | null> => {
    if (!node || seen.has(node.id)) return null;
    if (node.deletedAt || !isFolderRecord(node) || !isPrimaryRecord(node) ||
        !await belongsToScope(scope, node)) return null;
    seen.add(node.id);
    let display = displayPathOf(scope, node.path);
    const rawPid = node.parentId;
    const pid = rawPid == null ? "" : String(rawPid);
    const cleanPid = cleanPath(pid);
    const rootParent = pid === "root" || cleanPid === "root" ||
      ((!cleanPid || cleanPid === scope.name) && !display.includes("/"));
    let parentKey: string;
    if (rootParent) {
      parentKey = "root";
      if (!display) display = cleanPath(String(node.name || ""));
      if (!display) return null;
    } else {
      const parent = await resolveParent(scope, node, display);
      if (!parent) return null;
      const parentInfo = await visit(parent);
      if (!parentInfo) return null;
      if (!display) display = `${parentInfo.display}/${cleanPath(String(node.name || ""))}`;
      if (!parentInfo.display || !display.startsWith(`${parentInfo.display}/`)) return null;
      parentKey = parent.id;
    }
    if (!display || display.split("/").some(part => !part || part === "." || part === "..")) return null;
    const owners = await livePathOwners(scope, node.path, display);
    if (owners.some(owner => owner.id === node.id)) {
      return { id: node.id, display };
    }
    if (owners.length) {
      for (const owner of owners) {
        if (!isFolderRecord(owner) || !isPrimaryRecord(owner) || owner.deletedAt) return null;
        if (displayPathOf(scope, owner.path) !== display) return null;
        if (!await belongsToScope(scope, owner)) return null;
      }
      return { id: node.id, display };
    }
    const hasChild = async (parent: string) => getBlobBinding()
      ? (await fileRepository.listChildren(scope.name, parent)).some(row => row.id === node.id)
      : (await getList(keys.children(scope.name, parent))).includes(node.id);
    if (await hasChild(parentKey)) {
      return { id: node.id, display };
    }
    if (pid && pid !== parentKey && pid !== "root" &&
        await hasChild(pid)) {
      return { id: node.id, display };
    }
    return null;
  };
  return (await visit(folder))?.display ?? null;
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

async function requireFolder(scope: Scope, target: RuleTarget): Promise<FolderTarget> {
  assertTarget(target);
  const folder = await folderById(scope, target.folderId);
  if (!folder) throw new RetentionError(404, "unavailable");
  const display = await resolveLiveFolder(scope, folder);
  if (!display) throw new RetentionError(404, "unavailable");
  if (target.path !== undefined && displayPathOf(scope, target.path) !== display) {
    throw new RetentionError(404, "unavailable");
  }
  return { folder, display };
}

export async function listRetentionRules(scope: Scope): Promise<RetentionRule[]> {
  const rules = (await readRules())[scopeKey(scope)] ?? [];
  return Promise.all(rules.map(async (rule): Promise<RetentionRule> => {
    const record = typeof rule.folderId === "string" && rule.folderId
      ? await fileRepository.get(rule.folderId)
      : null;
    if (!record) return { ...rule, path: "", available: false, unavailableReason: "missing" };
    if (!await isEligibleFolder(scope, record)) {
      return { ...rule, path: "", available: false, unavailableReason: "other" };
    }
    const live = await resolveLiveFolder(scope, record);
    if (live) return { ...rule, path: live, available: true };
    const path = displayPathOf(scope, record.path) || cleanPath(String(record.name || ""));
    return { ...rule, path, available: false, unavailableReason: record.deletedAt ? "trashed" : "other" };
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

async function plan(scope: Scope, folder: FileRecord, display: string, keep: number) {
  const files = (await fileRepository.listChildren(scope.name, folder.id)).filter(file => {
    if (file.deletedAt || isFolderRecord(file) || typeof file.path !== "string" || !file.path) return false;
    if (file.parentId && file.parentId !== folder.id) return false;
    if (file.bucketName && file.bucketName !== scope.name) return false;
    if (file.userId && file.userId !== scope.userId) return false;
    if (!isPrimaryRecord(file)) return false;
    const name = cleanPath(String(file.name || file.path.split("/").pop() || ""));
    return Boolean(name) && displayPathOf(scope, file.path) === `${display}/${name}`;
  }).map(file => ({
    ...file,
    bucketName: file.bucketName || scope.name,
    userId: file.userId || scope.userId,
    parentId: file.parentId || folder.id,
  }));
  files.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : Number(a.id > b.id)));
  return { kept: Math.min(files.length, keep), overflow: files.slice(keep) };
}

export async function previewRetention(scope: Scope, target: RuleTarget, keep?: unknown): Promise<RetentionResult> {
  const { folder, display } = await requireFolder(scope, target);
  const count = keep === undefined
    ? (await readRules())[scopeKey(scope)]?.find(rule => rule.folderId === folder.id)?.keep
    : keep;
  if (!validRetentionCount(count)) throw new RetentionError(400, "invalidCount");
  const { kept, overflow } = await plan(scope, folder, display, count);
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
  const { folder, display } = await requireFolder(scope, target);
  const { kept, overflow } = await plan(scope, folder, display, rule.keep);
  if (!overflow.length) return { ...empty, kept };
  const result = await moveRecordsToTrash(scope.name, overflow, {
    retention: true,
    async eligible(file) {
      const owners = await livePathOwners(scope, file.path);
      if (owners.some(owner => owner.id !== file.id)) return false;
      const current = owners.find(owner => owner.id === file.id) ?? await fileRepository.get(file.id);
      if (!current || current.id !== file.id || current.deletedAt || isFolderRecord(current) || !isPrimaryRecord(current) ||
          current.updatedAt !== file.updatedAt || current.path !== file.path) return false;
      if (current.parentId && current.parentId !== folder.id) return false;
      return Boolean(await resolveLiveFolder(scope, folder)) && Boolean(await getDriver().head(file.path));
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
      if (getBlobBinding()) await recordFileEvent({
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
