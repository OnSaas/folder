import { TELEGRAM_EVENTS, type TelegramEvent } from "../../shared/telegram";
import type { Notification } from "../notifications/delivery";
import { messageBody, telegramApi } from "./api";
import { singaporeTime, sizeLabel, syncStatus } from "./commands";
import { readCredentials } from "./settings";
import { claimNotification, readDelivery, readSettings, recordDelivery, type Settings } from "./state";

export function telegramEvent(event: Notification["event"]): event is TelegramEvent {
  return TELEGRAM_EVENTS.some(value => value === event);
}

export function wantsTelegram(settings: Settings, event: TelegramEvent) {
  return Boolean(settings.enabled && settings.connection && settings.chat && settings.revision && settings.events.includes(event));
}

export function notificationText(notification: Notification) {
  const { task, status, stats, time } = notification;
  return [
    `Folder 同步｜${task.name}`,
    `状态：${syncStatus(status)}`,
    `复制 ${stats.copied}｜失败 ${stats.failed}｜跳过 ${stats.skipped}`,
    `大小：${sizeLabel(stats.bytes)}`,
    `时间：${singaporeTime(time)}（新加坡）`,
  ].join("\n");
}

export async function telegramRecipient(notification: Notification) {
  if (!telegramEvent(notification.event)) return;
  const settings = await readSettings();
  if (wantsTelegram(settings, notification.event) && !(await readDelivery(settings.revision)).autoDisabled) {
    return settings.revision;
  }
}

export async function dispatchTelegram(notification: Notification, revision: string) {
  if (!telegramEvent(notification.event)) return;
  const settings = await readSettings();
  if (settings.revision !== revision || !settings.chat || !settings.connection || !wantsTelegram(settings, notification.event)) return;
  if ((await readDelivery(revision)).autoDisabled) return;
  const credentials = await readCredentials(settings.connection);
  if (!credentials) throw new Error("Telegram credentials unavailable");
  if (!await claimNotification(notification.id, notification.event)) return;
  const result = await telegramApi(credentials.token, "sendMessage", messageBody(settings.chat.id, notificationText(notification)), { retry: true });
  await recordDelivery(revision, result);
}
