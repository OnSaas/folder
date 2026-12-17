import { TELEGRAM_EVENTS, TELEGRAM_WEBHOOK_PATH, type TelegramView } from "../../shared/telegram";
import { keys } from "../storage/keys";
import { delKey, getJson, setJson } from "../storage/kv";
import { decryptSecret, encryptSecret } from "../utils/storage-secret";
import { messageBody, telegramApi, validToken } from "./api";
import { createBindCode, editSettings, matchesSecret, randomHex, readDelivery, readSettings, recordDelivery, type Settings } from "./state";

type Credentials = { token: string; secret: string };

export async function readCredentials(id: string): Promise<Credentials | null> {
  const packed = await getJson<Credentials>(keys.telegram(id));
  if (!packed) return null;
  const [token, secret] = await Promise.all([decryptSecret(packed.token), decryptSecret(packed.secret)]);
  return { token, secret };
}

async function register(token: string, origin: string) {
  const url = new URL(TELEGRAM_WEBHOOK_PATH, origin);
  if (url.protocol !== "https:") throw createError({ status: 400, message: "Telegram webhook requires HTTPS" });
  const id = crypto.randomUUID();
  const secret = randomHex(32);
  await setJson(keys.telegram(id), { token: await encryptSecret(token), secret: await encryptSecret(secret) });
  const result = await telegramApi(token, "setWebhook", {
    url: url.href,
    secret_token: secret,
    allowed_updates: ["message"],
    drop_pending_updates: true,
  });
  if (!result.ok) {
    await delKey(keys.telegram(id)).catch(() => {});
    throw createError({ status: 502, message: "Telegram webhook registration failed" });
  }
  return id;
}

async function removeWebhook(token: string) {
  await telegramApi(token, "deleteWebhook", { drop_pending_updates: true }).catch(() => {});
}

export async function telegramView(): Promise<TelegramView> {
  const settings = await readSettings();
  return {
    configured: Boolean(settings.credential),
    registered: Boolean(settings.connection),
    enabled: settings.enabled,
    events: settings.events,
    chat: settings.chat,
    bindExpiresAt: settings.bind && settings.bind.expiresAt > Date.now() ? settings.bind.expiresAt : null,
    ...await readDelivery(settings.revision),
  };
}

export async function changeTelegram(input: unknown, origin: string) {
  const body = input as Record<string, unknown> | null;
  const action = body?.action;
  if (action === "test") {
    const settings = await readSettings();
    if (!settings.connection || !settings.chat || !settings.revision) {
      throw createError({ status: 409, message: "Bind Telegram first" });
    }
    const credentials = await readCredentials(settings.connection);
    if (!credentials) throw createError({ status: 503, message: "Telegram credentials unavailable" });
    const result = await telegramApi(credentials.token, "sendMessage", messageBody(settings.chat.id, "Folder 测试消息：Telegram 已连接"));
    await recordDelivery(settings.revision, result, true);
    return { view: await telegramView() };
  }
  if (!["save", "bind", "unbind", "remove", "resume"].includes(String(action))) {
    throw createError({ status: 400, message: "Invalid Telegram action" });
  }

  let code: string | undefined;
  const edited = await editSettings(async (settings, save) => {
    const previous = settings.credential ? await readCredentials(settings.credential) : null;
    if (settings.credential && !previous) throw createError({ status: 503, message: "Telegram credentials unavailable" });
    let next: Settings = { ...settings };
    if (action === "save") {
      const token = typeof body?.token === "string" ? body.token.trim() : "";
      const { enabled, events } = body ?? {};
      if ((token && !validToken(token)) || (!token && !previous) || typeof enabled !== "boolean"
        || !Array.isArray(events) || events.length > TELEGRAM_EVENTS.length || events.some(event => !TELEGRAM_EVENTS.includes(event))) {
        throw createError({ status: 400, message: "Invalid Telegram settings" });
      }
      const changed = Boolean(token && token !== previous?.token);
      next = { ...next, enabled, events: [...new Set(events)] };
      if (changed) {
        next.chat = null;
        next.bind = undefined;
        next.revision = undefined;
        next.credential = next.connection = await register(token, origin);
      } else if (enabled && !next.connection && !settings.enabled) {
        next.credential = next.connection = await register(previous!.token, origin);
        if (next.chat) next.revision = crypto.randomUUID();
      }
      if (!enabled) {
        next.connection = undefined;
        next.bind = undefined;
      }
    } else if (action === "bind") {
      if (!previous || !settings.enabled) throw createError({ status: 409, message: "Enable Telegram first" });
      if (!next.connection) next.credential = next.connection = await register(previous.token, origin);
      const generated = await createBindCode();
      code = generated.code;
      next.bind = generated.bind;
    } else if (action === "resume") {
      if (!settings.revision || !settings.connection) throw createError({ status: 409, message: "Enable Telegram first" });
      next.revision = crypto.randomUUID();
    } else {
      next.connection = undefined;
      next.chat = null;
      next.bind = undefined;
      next.revision = undefined;
      if (action === "remove") next.credential = undefined;
    }

    await save(next);
    if (next.credential && !next.connection && next.credential !== settings.credential) {
      const credentials = await readCredentials(next.credential);
      if (credentials) await removeWebhook(credentials.token);
    }
    if (previous && settings.credential !== next.credential) {
      // Re-registering the same bot already replaced its webhook.
      if (action === "remove" || (action === "save" && body?.token && String(body.token).trim() !== previous.token)) {
        await removeWebhook(previous.token);
      }
      await delKey(keys.telegram(settings.credential!)).catch(() => {});
    } else if (previous && settings.connection && !next.connection) {
      await removeWebhook(previous.token);
    }
  });
  if (!edited) throw createError({ status: 409, message: "Telegram settings are being edited" });
  return { view: await telegramView(), code };
}

export async function authorizeUpdate(header: string | undefined) {
  if (!header || header.length > 256) return null;
  const settings = await readSettings();
  const connection = settings.connection;
  if (!connection || !settings.enabled) return null;
  const credentials = await readCredentials(connection);
  return credentials && await matchesSecret(header, credentials.secret)
    ? { connection, token: credentials.token }
    : null;
}
