import { ageCutoff, shouldThrottle, type AutocleanSettings } from "../../shared/utils/autoclean";
import { bucketRepository } from "../repositories/bucket";
import { fileRepository } from "../repositories/file";
import { readFileIndex } from "../storage/file-index";
import { keys } from "../storage/keys";
import { getJson, setJson } from "../storage/kv";
import type { FileRecord } from "../storage/types";
import { putJson, readJson, type FolderBucket } from "../sync/r2-bucket";
import { autocleanStateKey } from "../sync/r2-layout";
import { getBlobBinding } from "../sync/runtime";
import { deleteTrashBlob } from "../utils/db";
import { cleanableKinds, cleanLogBatch, type CleanableKind, type LogProgress } from "./logs";
import type { AutocleanDirectory } from "./types";

const TRASH_SCAN_LIMIT = 128;
const TRASH_DELETE_LIMIT = 50;
const WORK_WINDOW_MS = 25_000;

type TrashCursor = Pick<FileRecord, "id" | "path" | "deletedAt" | "trashBatchId">;

type CleanupState = {
  lastRunAt: number;
  policy?: string;
  logs?: Partial<Record<CleanableKind, LogProgress>>;
  trashAfter?: TrashCursor;
  trashTree?: { root: TrashCursor; after?: TrashCursor; failed: boolean };
};

let override: AutocleanDirectory | null = null;

export function setAutocleanDirectory(next: AutocleanDirectory | null) {
  override = next;
}

export function currentDirectory(): AutocleanDirectory {
  return override ?? liveDirectory;
}

async function scope() {
  const userId = await getJson<string>(keys.owner());
  if (!userId) return null;
  const bucket = await bucketRepository.getByUser(userId);
  if (!bucket) return null;
  return { userId, bucketName: bucket.name };
}

function pathOf(file: FileRecord) {
  return file.path.replace(/\/+$/, "");
}

function comparePath(a: TrashCursor, b: TrashCursor) {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function positionAfter(rows: FileRecord[], matches: (file: FileRecord) => boolean) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (matches(rows[mid]!)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

async function cleanTrashBatch(bucket: FolderBucket, state: CleanupState, cutoff: number, deadline: number) {
  const current = await scope();
  if (!current) return { deleted: 0, failed: 0 };
  const index = await readFileIndex(bucket, true);
  // One read of the existing monolithic index. Only the bounded slice below
  // is visited for eligibility or passed to blob deletion.
  const trash = (index.trash.get(current.userId) ?? []).filter(file => file.bucketName === current.bucketName).sort(comparePath);
  const sameBatch = (a: TrashCursor, b: TrashCursor) =>
    (a.trashBatchId ?? null) === (b.trashBatchId ?? null);
  const folders = new Map<string, Set<FileRecord["trashBatchId"]>>();
  const seenKeys = new Set<string>();
  const sharedKeys = new Set<string>();
  for (const file of trash) {
    if (file.trashKey) {
      if (seenKeys.has(file.trashKey)) sharedKeys.add(file.trashKey);
      seenKeys.add(file.trashKey);
    }
    if (file.type !== "folder") continue;
    const path = pathOf(file);
    const batches = folders.get(path) ?? new Set();
    batches.add(file.trashBatchId ?? null);
    folders.set(path, batches);
  }
  const cursor = state.trashTree?.root ?? state.trashAfter;
  const includeCursor = state.trashTree !== undefined;
  let position = cursor ? positionAfter(trash, file => {
    const order = comparePath(file, cursor);
    return order < 0 || (!includeCursor && order === 0);
  }) : 0;
  const root = trash[position];
  if (state.trashTree && (!root || comparePath(root, state.trashTree.root) ||
      root.deletedAt !== state.trashTree.root.deletedAt || !sameBatch(root, state.trashTree.root))) {
    delete state.trashTree;
  }
  let scanned = 0;
  let deleted = 0;
  let failed = 0;
  const victims: FileRecord[] = [];

  async function remove(file: FileRecord) {
    try {
      if (file.trashKey && sharedKeys.has(file.trashKey)) throw new Error("Shared trash object key");
      const [claimed] = await fileRepository.claimTrash([file], "purging");
      await deleteTrashBlob(claimed!);
      victims.push(claimed!);
      return true;
    } catch {
      failed++;
      return false;
    }
  }

  while (position < trash.length && scanned < TRASH_SCAN_LIMIT && victims.length + failed < TRASH_DELETE_LIMIT) {
    if (Date.now() >= deadline) break;
    const file = trash[position++]!;
    const path = pathOf(file);
    scanned++;
    state.trashAfter = { path: file.path, id: file.id, deletedAt: file.deletedAt, trashBatchId: file.trashBatchId };
    const previousTree = state.trashTree;
    delete state.trashTree;
    if (!file.deletedAt || file.deletedAt >= cutoff) continue;
    const parent = index.byId.get(file.parentId);
    if (parent?.bucketName === current.bucketName && parent.deletedAt && parent.type === "folder" && sameBatch(parent, file)) continue;
    let covered = false;
    for (let slash = path.indexOf("/"); slash >= 0; slash = path.indexOf("/", slash + 1)) {
      if (folders.get(path.slice(0, slash))?.has(file.trashBatchId ?? null)) {
        covered = true;
        break;
      }
    }
    if (covered) continue;
    if (file.type !== "folder") {
      if (await remove(file)) deleted++;
      continue;
    }
    const prefix = path + "/";
    const start = positionAfter(trash, other => other.path < prefix);
    const tree = state.trashTree = previousTree ?? { root: state.trashAfter, failed: false };
    const after = tree.after;
    const resumeAt = after ? positionAfter(trash, other => comparePath(other, after) <= 0) : start;
    let child = resumeAt;
    for (; child < trash.length && trash[child]!.path.startsWith(prefix); child++) {
      if (scanned >= TRASH_SCAN_LIMIT || victims.length + failed >= TRASH_DELETE_LIMIT - 1 || Date.now() >= deadline) break;
      const member = trash[child]!;
      scanned++;
      if (sameBatch(file, member) && !await remove(member)) tree.failed = true;
      tree.after = { path: member.path, id: member.id };
    }
    if (child < trash.length && trash[child]!.path.startsWith(prefix)) break;
    // A row inserted or restored behind the cursor stays for a later pass.
    const remaining = trash.slice(start, resumeAt).some(member => sameBatch(file, member));
    if (!tree.failed && !remaining && await remove(file)) deleted++;
    delete state.trashTree;
  }
  if (position >= trash.length && !state.trashTree) delete state.trashAfter;
  if (victims.length) await fileRepository.purgeMany(victims, true);
  return { deleted, failed };
}

const liveDirectory: AutocleanDirectory = {
  async readSettings() {
    try {
      return await getJson(keys.autoclean());
    } catch (error) {
      if (!(error instanceof ReferenceError)) {
        console.error("Automatic cleanup settings could not be read", error instanceof Error ? error.name : "error");
      }
      return null;
    }
  },

  async writeSettings(settings) {
    await setJson(keys.autoclean(), settings);
  },

  async clean(settings, now) {
    const bucket = getBlobBinding();
    const throttled = { skipped: "throttled" as const, deletedLogs: 0, deletedTrash: 0, failed: 0 };
    if (!bucket) return throttled;
    const key = autocleanStateKey();
    const persisted = await readJson<CleanupState>(bucket, key);
    if (shouldThrottle(persisted?.value.lastRunAt, now)) return throttled;
    const policy = JSON.stringify(settings);
    const state: CleanupState = persisted?.value.policy === policy ? persisted.value : { lastRunAt: now, policy };
    state.lastRunAt = now;
    // The throttle window is also the lease. A crash leaves the claim and
    // prior cursor intact, and every new claimant must win this CAS.
    const claimedState = JSON.stringify(state);
    const claim = await putJson(bucket, key, state, persisted?.etag ?? "*");
    if (!claim) return throttled;
    const deadline = Date.now() + WORK_WINDOW_MS;

    let deletedLogs = 0;
    let deletedTrash = 0;
    let failed = 0;
    if (settings.logsEnabled) {
      const logs = state.logs ??= {};
      for (const kind of cleanableKinds) {
        if (Date.now() >= deadline) break;
        try {
          const progress = logs[kind] ??= {};
          const result = await cleanLogBatch(bucket, kind, progress, settings, now, deadline);
          deletedLogs += result.deleted;
          failed += result.failed;
          if (progress.complete && !progress.pending?.length) delete logs[kind];
        } catch (error) {
          failed++;
          console.error("Automatic cleanup skipped one log group", kind, error instanceof Error ? error.name : "error");
        }
      }
    }

    if (settings.trashEnabled && Date.now() < deadline) {
      const previous = state.trashAfter;
      const previousTree = state.trashTree && { ...state.trashTree };
      try {
        const result = await cleanTrashBatch(bucket, state, ageCutoff(now, settings.trashDays), deadline);
        deletedTrash = result.deleted;
        failed += result.failed;
      } catch (error) {
        state.trashAfter = previous;
        state.trashTree = previousTree;
        failed++;
        console.error("Automatic cleanup skipped trash", error instanceof Error ? error.name : "error");
      }
    }

    if (JSON.stringify(state) !== claimedState) {
      // The claimed state contains the previous progress if this write fails.
      await putJson(bucket, key, state, claim);
    }
    return { skipped: deletedLogs + deletedTrash + failed ? null : "idle", deletedLogs, deletedTrash, failed };
  },

  async listTrash() {
    const current = await scope();
    if (!current) return [];
    const files = await fileRepository.listTrash(current.userId);
    return files.flatMap(file => file.bucketName === current.bucketName && file.deletedAt ? [{
      id: file.id,
      name: file.name,
      path: file.path,
      parentId: file.parentId || "",
      type: file.type,
      size: file.size || 0,
      deletedAt: file.deletedAt,
      trashBatchId: file.trashBatchId,
    }] : []);
  },
};
