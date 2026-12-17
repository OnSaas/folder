import type { TelegramDelivery } from "../../shared/telegram";
import { DELIVERY_TIMEOUT_MS, RETRY_DELAYS_MS } from "../notifications/delivery";

export const validToken = (token: string) => /^\d{1,20}:[A-Za-z0-9_-]{20,100}$/.test(token);

type Options = {
  retry?: boolean;
  fetcher?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

export async function telegramApi(
  token: string,
  method: "setWebhook" | "deleteWebhook" | "sendMessage",
  body: object,
  { retry = false, fetcher = fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }: Options = {},
): Promise<TelegramDelivery> {
  const result = (ok: boolean, httpStatus: number | null, reason?: TelegramDelivery["reason"]) =>
    ({ ok, httpStatus, time: new Date().toISOString(), reason });
  if (!validToken(token)) return result(false, null, "rejected");
  let status: TelegramDelivery;
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(controller.signal.reason);
      }, DELIVERY_TIMEOUT_MS);
    });
    try {
      const request = async () => {
        const response = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          redirect: "error",
          signal: controller.signal,
        });
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          return result(false, response.status, "rejected");
        }
        const value = await response.json() as { ok?: boolean } | null;
        return value?.ok === true ? result(true, response.status) : result(false, response.status, "rejected");
      };
      status = await Promise.race([request(), timeout]);
      const code = status.httpStatus;
      if (status.ok || (code !== null && code < 500 && ![408, 429].includes(code))) return status;
    } catch {
      status = result(false, null, controller.signal.aborted ? "timeout" : "network");
    } finally {
      clearTimeout(timer);
    }
    const delay = RETRY_DELAYS_MS[attempt];
    if (!retry || delay === undefined) return status;
    await sleep(delay);
  }
}

export function messageBody(chatId: string, text: string) {
  // Leave room for supplementary characters within Telegram's 4096 limit.
  const clipped = text.length > 3900 ? text.slice(0, 3899).replace(/[\uD800-\uDBFF]$/, "") + "…" : text;
  return { chat_id: chatId, text: clipped, link_preview_options: { is_disabled: true } };
}
