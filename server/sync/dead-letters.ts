import type { FolderBucket } from "./r2-bucket";
import type { DeadLetterDocument } from "./r2-layout";
import type { SyncQueueMessage, SyncQueueMessageLike } from "./queue";
import { retryDelaySeconds, sendSyncMessage } from "./queue";
import { cloudflareEnv, getBlobBinding } from "./runtime";
import {
  isReplayEligible,
  listDeadLetterDocs,
  mutateDeadLetter,
  readDeadLetter,
  saveDeadLetterDoc,
} from "./r2-journal";

export function isDeadLetterQueue(name?: string) {
  return name === (cloudflareEnv()?.SYNC_QUEUE_DLQ_NAME || "folder-sync-dlq");
}

function persistableMessage(value: unknown): SyncQueueMessage | undefined {
  const body = value as SyncQueueMessage | null;
  switch (body?.type) {
    case "scan":
      if (typeof body.runId === "string") return { type: "scan", runId: body.runId };
      break;
    case "batch":
      if (typeof body.runId === "string" && Array.isArray(body.itemIds) &&
          body.itemIds.every(id => typeof id === "string")) {
        return { type: "batch", runId: body.runId, itemIds: body.itemIds };
      }
      break;
    case "tick":
      return { type: "tick", reason: body.reason, token: body.token };
    case "event":
      return { type: "event", reason: body.reason };
    case "webhook":
      if (body.notification && Array.isArray(body.recipients)) {
        return {
          type: "webhook", notification: body.notification,
          recipients: body.recipients.map(({ id, revision }) => ({ id, revision })),
          telegram: body.telegram,
        };
      }
  }
}

export async function saveDeadLetter(message: SyncQueueMessageLike, queue?: string) {
  const bucket = getBlobBinding();
  if (!bucket || !message.id) throw new Error("Missing dead-letter storage or message ID");
  const payload = persistableMessage(message.body);
  const runId = payload?.type === "batch" || payload?.type === "scan" ? payload.runId : null;
  await saveDeadLetterDoc(bucket, {
    id: message.id,
    runId,
    message: payload,
    attempts: message.attempts,
    queue,
    createdAt: Date.now(),
    replayRequestedAt: null,
    replayClaimUntil: 0,
    replayedAt: null,
  });
}

async function replayMessage(
  bucket: FolderBucket, doc: DeadLetterDocument,
): Promise<SyncQueueMessage | undefined> {
  const message = doc.message;
  if (doc.runId) {
    if (!(await isReplayEligible(bucket, doc.runId))) return;
    if (message?.type === "batch") return { ...message, runId: doc.runId, replayId: doc.id };
    return { type: "scan", runId: doc.runId, replayId: doc.id };
  }
  if (message?.type === "tick" || message?.type === "event" || message?.type === "webhook") return message;
}

export async function eligibleReplayRun(id: string) {
  const bucket = getBlobBinding();
  if (!bucket) return undefined;
  const letter = await readDeadLetter(bucket, id);
  if (!letter?.runId || letter.replayRequestedAt == null) return undefined;
  if (!(await isReplayEligible(bucket, letter.runId))) return undefined;
  return { run_id: letter.runId };
}

export async function requestDeadLetterReplay(id: string) {
  const bucket = getBlobBinding();
  if (!bucket) return "unavailable";
  const record = await readDeadLetter(bucket, id);
  if (!record) return "missing";
  if (record.replayedAt != null) return "sent";
  if (!(await replayMessage(bucket, record))) return "conflict";
  if (record.replayRequestedAt == null) {
    const marked = await mutateDeadLetter(bucket, id, doc => {
      if (doc.replayedAt != null) return "conflict";
      return { ...doc, replayRequestedAt: doc.replayRequestedAt ?? Date.now() };
    });
    if (marked !== "ok") {
      const current = await readDeadLetter(bucket, id);
      return current?.replayedAt != null ? "sent" : "conflict";
    }
  }
  return await sendDeadLetterReplay(id) ? "sent" : "pending";
}

async function sendDeadLetterReplay(id: string) {
  const bucket = getBlobBinding();
  if (!bucket) return false;
  const letter = await readDeadLetter(bucket, id);
  if (!letter) return false;
  const message = await replayMessage(bucket, letter);
  if (!message) return false;
  const now = Date.now();
  const until = now + retryDelaySeconds(letter.replayAttempts ?? 1) * 1000;
  const claimed = await mutateDeadLetter(bucket, id, doc => {
    if (doc.replayRequestedAt == null || doc.replayedAt != null || doc.replayClaimUntil > Date.now()) {
      return "skip";
    }
    return { ...doc, replayClaimUntil: until, replayAttempts: (doc.replayAttempts ?? 0) + 1 };
  });
  if (claimed !== "ok") return false;
  try {
    if (!await sendSyncMessage(message)) return false;
    await mutateDeadLetter(bucket, id, doc => {
      if (doc.replayClaimUntil !== until) return "skip";
      return { ...doc, replayedAt: Date.now(), replayClaimUntil: 0 };
    });
    return true;
  } catch (error) {
    console.warn("Dead-letter replay delayed", id, error instanceof Error ? error.name : "error");
    return false;
  }
}

export async function recoverDeadLetterReplays() {
  const bucket = getBlobBinding();
  if (!bucket) return;
  const now = Date.now();
  const pending = (await listDeadLetterDocs(bucket))
    .filter(doc => doc.replayedAt == null && doc.replayRequestedAt != null && doc.replayClaimUntil <= now)
    .sort((a, b) => (a.replayRequestedAt ?? 0) - (b.replayRequestedAt ?? 0))
    .slice(0, 10);
  for (const doc of pending) {
    await sendDeadLetterReplay(doc.id);
  }
}
