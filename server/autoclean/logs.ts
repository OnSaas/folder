import { ageCutoff, type AutocleanSettings } from "../../shared/utils/autoclean";
import type { TransferItem } from "../storage/types";
import { readJson, type FolderBucket } from "../sync/r2-bucket";
import {
  archiveKey, eventIdemKey, itemsPrefix, monthOf, runKey, safeObjectId, statsPrefix,
  type DeadLetterDocument, type IdemPointer, type RunDocument, type StoredFileEvent, type WriteLogDocument,
} from "../sync/r2-layout";
import {
  ACTIVE_RUN, ARCHIVE_DEAD, ARCHIVE_EVENT, ARCHIVE_ITEM, ARCHIVE_RUN, CLEANABLE_ITEM,
  DEAD_FILE, EVENT_FILE, ITEM_FILE, RUN_FILE,
} from "../sync/r2-purge";

export const LOG_PAGE = 24;
const CHILD_PAGE = 16;
const CHILD_SCAN_LIMIT = 32;
const RUN_COMPLETE = new Set(["success", "failed", "error"]);
const ARCHIVE_ROOT = ".folder/archive/";

const sources = {
  "sync-runs": [".folder/sync/runs/", RUN_FILE, ARCHIVE_RUN],
  "dead-letters": [".folder/sync/dead-letters/", DEAD_FILE, ARCHIVE_DEAD],
  "transfer-items": [".folder/sync/items/", ITEM_FILE, ARCHIVE_ITEM],
  "file-events": [".folder/events/", EVENT_FILE, ARCHIVE_EVENT],
  "write-log": [".folder/write-log/", /^\.folder\/write-log\/[^/]+\.json$/, null],
} as const;

export const cleanableKinds = Object.keys(sources) as (keyof typeof sources)[];
export type CleanableKind = typeof cleanableKinds[number];

type Rank = { id: string; at: number };
type Candidate = Rank & { key: string; archiveMonth?: string; idem?: string };
type TreeCursor = { prefix: number; cursor?: string };
export type LogProgress = {
  live?: string | null;
  archive?: string | null;
  top?: Rank[];
  boundary?: Rank;
  pending?: Candidate[];
  tree?: TreeCursor;
  complete?: boolean;
};

function newestFirst(a: Rank, b: Rank) {
  return b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

async function candidate(bucket: FolderBucket, kind: CleanableKind, key: string): Promise<Candidate | null> {
  const archived = key.startsWith(ARCHIVE_ROOT);
  const match = archived ? key.slice(ARCHIVE_ROOT.length).split("/", 1)[0] : undefined;
  const liveKey = archived ? `.folder/${key.slice(ARCHIVE_ROOT.length + match!.length + 1)}` : key;
  // Only count the live copy when an archive copy is being published.
  if (archived && await bucket.head(liveKey)) return null;
  const row = (await readJson<RunDocument | DeadLetterDocument | TransferItem | StoredFileEvent | WriteLogDocument>(bucket, key))?.value;
  if (!row?.id) return null;
  let at: number;
  let archiveAt: number | undefined;
  let idem: string | undefined;
  if (kind === "sync-runs") {
    const run = row as RunDocument;
    if (!RUN_COMPLETE.has(run.status)) return null;
    at = run.finishedAt ?? run.startedAt;
  } else if (kind === "dead-letters") {
    const letter = row as DeadLetterDocument;
    if (letter.runId) {
      const run = await readJson<RunDocument>(bucket, runKey(letter.runId));
      if (run && ACTIVE_RUN.has(run.value.status)) return null;
    }
    at = letter.createdAt;
    archiveAt = letter.replayedAt ?? at;
  } else if (kind === "transfer-items") {
    const item = row as TransferItem;
    if (!CLEANABLE_ITEM.has(item.status) || await bucket.head(runKey(item.runId))) return null;
    if (match && await bucket.head(archiveKey(runKey(item.runId), match))) return null;
    at = item.updatedAt;
    archiveAt = at;
  } else if (kind === "file-events") {
    const event = row as StoredFileEvent;
    if (event.status !== "processed") return null;
    at = event.createdAt;
    archiveAt = event.processedAt ?? at;
    idem = event.idempotencyKey;
  } else {
    const write = row as WriteLogDocument;
    if (write.stage !== "completed") return null;
    at = write.updatedAt;
  }
  if (!Number.isFinite(at)) return null;
  return { id: row.id, key, at, archiveMonth: match ?? (archiveAt ? monthOf(archiveAt) : undefined), idem };
}

async function scanPage(bucket: FolderBucket, kind: CleanableKind, progress: LogProgress, failed: () => void) {
  const [prefix, livePattern, archivePattern] = sources[kind];
  const rows: Candidate[] = [];
  for (const [part, path, pattern] of [
    ["live", prefix, livePattern], ["archive", ARCHIVE_ROOT, archivePattern],
  ] as const) {
    if (!pattern || progress[part] === null) continue;
    const page = await bucket.list({ prefix: path, cursor: progress[part], limit: LOG_PAGE }).catch(() => null);
    if (!page) {
      failed();
      continue;
    }
    for (const { key } of page.objects) {
      if (!key || !pattern.test(key)) continue;
      try {
        const row = await candidate(bucket, kind, key);
        if (row) rows.push(row);
      } catch {
        failed();
      }
    }
    progress[part] = page.truncated ? page.cursor : null;
  }
  return rows;
}

function treePrefixes(kind: CleanableKind, row: Candidate) {
  const prefixes = kind === "sync-runs"
    ? [itemsPrefix(row.id), statsPrefix(row.id)]
    : kind === "file-events" ? [`.folder/events/${safeObjectId(row.id)}/deliveries/`] : [];
  return row.archiveMonth ? [...prefixes, ...prefixes.map(prefix => archiveKey(prefix, row.archiveMonth!))] : prefixes;
}

async function pruneTree(
  bucket: FolderBucket, kind: CleanableKind, row: Candidate, tree: TreeCursor,
  budget: { left: number }, deadline: number,
) {
  const prefixes = treePrefixes(kind, row);
  while (tree.prefix < prefixes.length && budget.left > 0) {
    if (Date.now() >= deadline) return false;
    const prefix = prefixes[tree.prefix]!;
    const items = prefix.includes("/sync/items/");
    const page = await bucket.list({ prefix, cursor: tree.cursor, limit: Math.min(CHILD_PAGE, budget.left) });
    budget.left -= Math.max(1, page.objects.length);
    const keys: string[] = [];
    for (const { key } of page.objects) {
      if (!key) continue;
      if (items) {
        const item = (await readJson<TransferItem>(bucket, key))?.value;
        if (!item || !CLEANABLE_ITEM.has(item.status)) continue;
      }
      keys.push(key);
    }
    if (keys.length && Date.now() >= deadline) return false;
    if (keys.length) await bucket.delete(keys);
    if (page.truncated) {
      tree.cursor = page.cursor;
    } else {
      tree.prefix++;
      delete tree.cursor;
    }
  }
  return tree.prefix === prefixes.length;
}

export async function cleanLogBatch(
  bucket: FolderBucket, kind: CleanableKind, progress: LogProgress, settings: AutocleanSettings,
  now: number, deadline: number,
) {
  let failed = 0;
  let deleted = 0;
  if (!progress.pending?.length && !progress.complete) {
    const cutoff = ageCutoff(now, settings.logKeepDays);
    const first = progress.live === undefined && progress.archive === undefined;
    const rows = await scanPage(bucket, kind, progress, () => { failed++; });
    const done = progress.live === null && (!sources[kind][2] || progress.archive === null);
    if (!progress.boundary) {
      const ranks = new Map((progress.top ?? []).map(row => [row.id, row]));
      for (const { id, at } of rows) {
        if (at >= cutoff && (!ranks.has(id) || ranks.get(id)!.at < at)) ranks.set(id, { id, at });
      }
      const top = [...ranks.values()].sort(newestFirst).slice(0, settings.logKeepCount);
      progress.pending = rows.filter(row => row.at < cutoff);
      if (done) {
        delete progress.top;
        const boundary = top.length === settings.logKeepCount ? top.at(-1) : undefined;
        if (boundary && !first) {
          progress.boundary = boundary;
          delete progress.live;
          delete progress.archive;
        } else {
          if (boundary) progress.pending = rows.filter(row => row.at < cutoff || newestFirst(row, boundary) > 0);
          progress.complete = true;
        }
      } else {
        progress.top = top;
      }
    } else {
      const boundary = progress.boundary;
      progress.pending = rows.filter(row => row.at < cutoff || newestFirst(row, boundary) > 0);
      progress.complete = done;
    }
  }

  const budget = { left: CHILD_SCAN_LIMIT };
  const removals: string[] = [];
  let processed = 0;
  for (const queued of (progress.pending ?? []).slice(0, LOG_PAGE)) {
    if (Date.now() >= deadline) break;
    try {
      const row = await candidate(bucket, kind, queued.key);
      if (row?.id === queued.id && row.at === queued.at) {
        const tree = progress.tree ??= { prefix: 0 };
        if (!await pruneTree(bucket, kind, row, tree, budget, deadline)) break;
        if (row.idem) {
          const key = eventIdemKey(row.idem);
          if ((await readJson<IdemPointer>(bucket, key))?.value.eventId === row.id) removals.push(key);
        }
        removals.push(row.key);
        if (row.archiveMonth && !row.key.startsWith(ARCHIVE_ROOT)) {
          removals.push(archiveKey(row.key, row.archiveMonth));
        }
        deleted++;
      }
    } catch {
      failed++;
    }
    delete progress.tree;
    processed++;
  }
  if (removals.length && Date.now() >= deadline) {
    delete progress.tree;
    return { deleted: 0, failed };
  }
  if (removals.length) {
    try {
      await bucket.delete([...new Set(removals)]);
    } catch {
      delete progress.tree;
      return { deleted: 0, failed: failed + deleted };
    }
  }
  progress.pending?.splice(0, processed);
  return { deleted, failed };
}
