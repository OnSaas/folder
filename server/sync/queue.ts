import type { Notification } from "../notifications/delivery";
import { cloudflareEnv } from "./runtime";

export type SyncQueueMessage =
  | { type: "tick"; reason?: string; token?: string }
  | { type: "event"; reason?: string }
  | { type: "webhook"; notification: Notification; recipients: { id: string; revision: string }[]; telegram?: string }
  | { type: "scan"; runId: string; replayId?: string }
  | { type: "batch"; runId: string; itemIds: string[]; replayId?: string };

export type SyncQueueProducer = {
  send(message: SyncQueueMessage, opts?: { delaySeconds?: number }): Promise<void>;
};

export type SyncQueueMessageLike = {
  id?: string;
  attempts?: number;
  body: unknown;
  ack(): void;
  retry(opts?: { delaySeconds?: number }): void;
};

export type SyncQueueBatchLike = {
  queue?: string;
  messages: SyncQueueMessageLike[];
};

let queueOverride: SyncQueueProducer | null = null;

export function setSyncQueueOverride(queue: SyncQueueProducer | null) {
  queueOverride = queue;
}

export function getSyncQueue(): SyncQueueProducer | null {
  if (queueOverride) return queueOverride;
  const candidate = cloudflareEnv()?.SYNC_QUEUE as SyncQueueProducer | undefined;
  return candidate && typeof candidate.send === "function" ? candidate : null;
}

/**
 * Best-effort enqueue. Returns false when no queue binding is present so the
 * caller can fall back to inline execution during local development.
 */
export async function sendSyncMessage(
  message: SyncQueueMessage,
  opts?: { delaySeconds?: number }
): Promise<boolean> {
  const queue = getSyncQueue();
  if (!queue) return false;
  const delay = opts?.delaySeconds;
  await queue.send(message, delay ? { delaySeconds: Math.max(0, Math.round(delay)) } : undefined);
  return true;
}

export function retryDelaySeconds(attempts = 0) {
  return Math.min(3600, 30 * 2 ** Math.max(0, attempts));
}
