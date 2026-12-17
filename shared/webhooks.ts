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

export const WEBHOOK_PAYLOAD_FORMATS = ["event", "title-body"] as const;
export type WebhookPayloadFormat = typeof WEBHOOK_PAYLOAD_FORMATS[number];
export const MAX_WEBHOOK_TEMPLATE_LENGTH = 2_000;

export const WEBHOOK_TEMPLATE_FIELDS = ["taskName", "event", "status", "time", "copied", "failed", "skipped", "bytes"] as const;
export const DEFAULT_WEBHOOK_TEMPLATES = {
  titleTemplate: "{{taskName}} · {{status}}",
  bodyTemplate: "Copied: {{copied}} · Failed: {{failed}} · Skipped: {{skipped}}\nSize: {{bytes}} · Time: {{time}}",
};

export type WebhookPayloadSettings = {
  payloadFormat: WebhookPayloadFormat;
  titleTemplate: string;
  bodyTemplate: string;
};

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

export type WebhookDetails = WebhookView & WebhookPayloadSettings & { url: string; secret: string };
