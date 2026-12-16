import type { SyncQueueMessageLike } from "./queue";
import { sendSyncMessage } from "./queue";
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

export async function saveDeadLetter(message: SyncQueueMessageLike) {
  const bucket = getBlobBinding();
  if (!bucket || !message.id) throw new Error("Missing dead-letter storage or message ID");
  const body = message.body as { type?: unknown; runId?: unknown } | null;
  const runId = (body?.type === "batch" || body?.type === "scan") && typeof body.runId === "string"
    ? body.runId : null;
  await saveDeadLetterDoc(bucket, {
    id: message.id,
    runId,
    createdAt: Date.now(),
    replayRequestedAt: null,
    replayClaimUntil: 0,
    replayedAt: null,
  });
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
  if (!(await isReplayEligible(bucket, record.runId))) return "conflict";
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
  if (!letter?.runId || !(await isReplayEligible(bucket, letter.runId))) return false;
  const now = Date.now();
  const until = now + 60_000;
  let claimedRun: string | null = null;
  const claimed = await mutateDeadLetter(bucket, id, doc => {
    if (doc.replayRequestedAt == null || doc.replayedAt != null || doc.replayClaimUntil > Date.now() || !doc.runId) {
      return "skip";
    }
    claimedRun = doc.runId;
    return { ...doc, replayClaimUntil: until };
  });
  if (claimed !== "ok" || !claimedRun) return false;
  const runId: string = claimedRun;
  try {
    if (!await sendSyncMessage({ type: "scan", runId, replayId: id })) return false;
    await mutateDeadLetter(bucket, id, doc => {
      if (doc.replayClaimUntil !== until) return "skip";
      return { ...doc, replayedAt: Date.now() };
    });
    return true;
  } catch (error) {
    console.warn("Dead-letter replay delayed", id, error instanceof Error ? error.name : "error");
    return false;
  } finally {
    await mutateDeadLetter(bucket, id, doc => {
      if (doc.replayClaimUntil !== until) return "skip";
      return { ...doc, replayClaimUntil: 0 };
    });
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
    if (await isReplayEligible(bucket, doc.runId)) await sendDeadLetterReplay(doc.id);
  }
}
