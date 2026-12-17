import type { DeliveryStatus } from "./webhooks";

export const TELEGRAM_WEBHOOK_PATH = "/api/telegram/webhook";
export const TELEGRAM_EVENTS = ["sync.completed", "sync.failed", "sync.cancelled"] as const;
export type TelegramEvent = typeof TELEGRAM_EVENTS[number];
export const DEFAULT_TELEGRAM_EVENTS: TelegramEvent[] = ["sync.completed", "sync.failed"];

export type TelegramChat = { id: string; username?: string };
export type TelegramDelivery = DeliveryStatus & { reason?: "timeout" | "network" | "rejected" };
export type TelegramView = {
  configured: boolean;
  registered: boolean;
  enabled: boolean;
  events: TelegramEvent[];
  chat: TelegramChat | null;
  autoDisabled: boolean;
  lastDelivery: TelegramDelivery | null;
  bindExpiresAt: number | null;
};
