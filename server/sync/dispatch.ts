import {
  consumeFileEvents,
  processItemBatch,
  runSchedulerTick,
  scanRunStep,
} from "./engine";
import { requireSyncStore } from "./runtime";
import type { SyncQueueBatchLike, SyncQueueMessage } from "./queue";
import { retryDelaySeconds } from "./queue";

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
  if (message.type === "scan") {
    await scanRunStep(store, message.runId);
    return;
  }
  if (message.type === "batch") {
    await processItemBatch(store, message.runId, message.itemIds);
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
