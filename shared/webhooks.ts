export const WEBHOOK_EVENTS = [
  "sync.completed",
  "sync.failed",
  "sync.cancelled",
  "transfer.completed",
  "transfer.failed",
  "transfer.cancelled",
] as const;

export type WebhookEvent = typeof WEBHOOK_EVENTS[number];
export const DEFAULT_WEBHOOK_EVENTS: WebhookEvent[] = ["sync.completed", "sync.failed"];
export const MAX_WEBHOOKS = 10;

export type DeliveryStatus = {
  ok: boolean;
  time: string;
  httpStatus: number | null;
};

export type WebhookView = {
  id: string;
  name: string;
  enabled: boolean;
  events: WebhookEvent[];
  autoDisabled: boolean;
  lastDelivery: DeliveryStatus | null;
};

export type WebhookDetails = WebhookView & { url: string; secret: string };
