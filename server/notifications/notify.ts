import type { SyncRun } from "../storage/types";
import { sendSyncMessage } from "../sync/queue";
import { deliver, notificationForRun, type Notification } from "./delivery";
import { claimDelivery, decryptTarget, deliveryState, eligible, readWebhooks, recordDelivery } from "./store";

type Waitable = {
  waitUntil?: (promise: Promise<unknown>) => void;
  context?: { waitUntil?: (promise: Promise<unknown>) => void };
};

type Recipient = { id: string; revision: string };

export async function dispatchNotification(notification: Notification, recipients: Recipient[]) {
  const { siteId, webhooks } = await readWebhooks();
  const hooks = webhooks.filter(hook => recipients.some(row => row.id === hook.id && row.revision === hook.revision));

  // Workers allow six simultaneous outbound connections.
  for (let offset = 0; offset < hooks.length; offset += 5) {
    const results = await Promise.allSettled(hooks.slice(offset, offset + 5).map(async hook => {
      if (notification.event === "webhook.test" || !hook.enabled || !hook.events.includes(notification.event)) return;
      if (!eligible(hook, notification.event, await deliveryState(hook))) return;
      const target = await decryptTarget(hook);
      if (!await claimDelivery(hook, notification.id)) return;
      const status = await deliver(target, notification, siteId);
      await recordDelivery(hook, status, false);
    }));
    const failed = results.find(result => result.status === "rejected");
    // On a queue retry, already-claimed deliveries will be skipped.
    if (failed?.status === "rejected") throw failed.reason;
  }
}

export async function notifyRun(run: SyncRun, name: string, event?: Waitable, authFailure = false) {
  const notification = notificationForRun(run, name, authFailure);
  if (!notification || notification.event === "webhook.test") return;
  const eventType = notification.event;
  const task = (async () => {
    const { webhooks } = await readWebhooks();
    const matching = webhooks.filter(hook => hook.enabled && hook.events.includes(eventType));
    const states = await Promise.all(matching.map(deliveryState));
    const recipients = matching
      .filter((hook, index) => eligible(hook, eventType, states[index]))
      .map(({ id, revision }) => ({ id, revision }));
    if (!recipients.length) return;
    try {
      if (await sendSyncMessage({ type: "webhook", notification, recipients })) return;
    } catch {
      console.warn("Webhook queue unavailable", notification.id);
    }
    await dispatchNotification(notification, recipients);
  })().catch(() => console.warn("Webhook dispatch failed", notification.id));

  try {
    if (event?.waitUntil) {
      event.waitUntil(task);
      return;
    }
    if (event?.context?.waitUntil) {
      event.context.waitUntil(task);
      return;
    }
  } catch {
    // When the platform cannot keep the promise alive, finish it inline.
  }
  await task;
}
