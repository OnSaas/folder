import { messageBody, telegramApi } from "../../telegram/api";
import { commandReply, readMessage } from "../../telegram/commands";
import { telegramServices } from "../../telegram/services";
import { authorizeUpdate } from "../../telegram/settings";
import { readSettings } from "../../telegram/state";
import { MAX_UPDATE_BYTES, readUpdate } from "../../telegram/webhook";

export default defineEventHandler(async event => {
  const target = await authorizeUpdate(getHeader(event, "x-telegram-bot-api-secret-token"));
  if (!target) throw createError({ status: 401 });
  const { connection, token } = target;

  const length = getHeader(event, "content-length");
  if (length && Number(length) > MAX_UPDATE_BYTES) return { ok: true };
  // Read the bounded request before returning, while its stream is still available.
  const message = readMessage(await readUpdate(getRequestWebStream(event), length));
  if (message) {
    const work = (async () => {
      const current = await readSettings();
      if (current.connection !== connection) return;
      const wasBound = current.chat?.id === message.chat.id;
      const reply = await commandReply(message, current.chat?.id, telegramServices(connection, message.chat.id))
        .catch(() => "暂时无法处理，请稍后重试");
      const latest = await readSettings();
      if (latest.connection !== connection || (wasBound && latest.chat?.id !== message.chat.id)) return;
      await telegramApi(token, "sendMessage", messageBody(message.chat.id, reply));
    })().catch(() => console.warn("Telegram update failed"));
    if (event.waitUntil) event.waitUntil(work);
    else if (event.context.waitUntil) event.context.waitUntil(work);
    else void work;
  }
  return { ok: true };
});
