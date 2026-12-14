import {
  consumeFileEvents,
  processItemBatch,
  runSchedulerTick,
  scanRunStep,
} from "./engine";
import { requireSyncStore } from "./runtime";
import type { SyncQueueBatchLike, SyncQueueMessage } from "./queue";
import { retryDelaySeconds, sendSyncMessage } from "./queue";

export async function handleSyncMessage(message: SyncQueueMessage): Promise<void> {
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
    const run = await store.getRun(message.runId);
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
      if (message.type === "scan") await scanRunStep(store, run.id);
      else await processItemBatch(store, run.id, message.itemIds);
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
      await handleSyncMessage(message.body as SyncQueueMessage);
      message.ack();
      acked += 1;
    } catch {
      message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
      retried += 1;
    }
  }
  return { acked, retried };
}
