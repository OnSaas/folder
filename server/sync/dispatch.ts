import { dispatchNotification } from "../notifications/notify";
import { eligibleReplayRun, isDeadLetterQueue, saveDeadLetter } from "./dead-letters";
import { R2SyncStore } from "./r2";
import {
  consumeFileEvents,
  finalizeRun,
  SYNC_BATCH_SIZE,
  processItemBatch,
  runSchedulerTick,
  scanRunStep,
} from "./engine";
import { requireSyncStore } from "./runtime";
import type { SyncQueueBatchLike, SyncQueueMessage } from "./queue";
import { retryDelaySeconds, sendSyncMessage } from "./queue";

export async function handleSyncMessage(message: SyncQueueMessage): Promise<void> {
  if (message.type === "webhook") {
    await dispatchNotification(message.notification, message.recipients, message.telegram);
    return;
  }
  const store = requireSyncStore();
  if (message.type === "tick") {
    await runSchedulerTick({ store });
    return;
  }
  if (message.type === "event") {
    await consumeFileEvents(store);
    return;
  }
  if (message.type === "scan" || message.type === "batch") {
    if (message.type === "scan" && message.replayId &&
        (await eligibleReplayRun(message.replayId))?.run_id !== message.runId) return;
    const run = await store.getRunState(message.runId);
    if (!run || run.trigger === "immediate" || !["running", "queued"].includes(run.status)) return;
    const token = crypto.randomUUID();
    const now = Date.now();
    if (!await store.tryClaimRun(run.id, token, now, now + 15 * 60_000)) {
      if (!await sendSyncMessage(message, { delaySeconds: 10 })) {
        throw new Error("Run is already being processed");
      }
      return;
    }
    try {
      const worker = store instanceof R2SyncStore ? store.withLease(run.id, token) : store;
      const current = await worker.getRunState(run.id);
      if (current?.phase === "scan") await scanRunStep(worker, run.id);
      if (current?.phase === "transfer") {
        const pending = await worker.listPendingItems(run.id);
        const ready = pending.filter(item => (item.nextAttemptAt ?? 0) <= now);
        await processItemBatch(worker, run.id, ready.slice(0, SYNC_BATCH_SIZE).map(item => item.id));
      }
      if (current?.phase === "cleanup") await finalizeRun(worker, run.id);
    } finally {
      await store.releaseRun(run.id, token);
    }
    return;
  }
  throw new Error(`Unknown sync queue message: ${String((message as { type?: string }).type)}`);
}

export async function handleSyncQueueBatch(batch: SyncQueueBatchLike): Promise<{
  acked: number;
  retried: number;
}> {
  let acked = 0;
  let retried = 0;
  for (const message of batch.messages) {
    try {
      if (isDeadLetterQueue(batch.queue)) await saveDeadLetter(message);
      else await handleSyncMessage(message.body as SyncQueueMessage);
      message.ack();
      acked += 1;
    } catch {
      message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
      retried += 1;
    }
  }
  return { acked, retried };
}
