import {
  DEFAULT_WEBHOOK_TEMPLATES, MAX_WEBHOOKS, MAX_WEBHOOK_TEMPLATE_LENGTH, WEBHOOK_EVENTS,
  type DeliveryStatus, type WebhookDetails, type WebhookEvent, type WebhookPayloadSettings, type WebhookView,
} from "../../shared/webhooks";
import { keys } from "../storage/keys";
import { getJson, setJson } from "../storage/kv";
import { mutateJson, putJson, readJson } from "../sync/r2-bucket";
import { MemoryFolderBucket } from "../sync/r2-memory";
import { getBlobBinding } from "../sync/runtime";
import { UnsafeUrlError } from "../utils/ssrf";
import { decryptSecret, encryptSecret } from "../utils/storage-secret";
import { FAILURE_THRESHOLD, validateWebhookUrl } from "./delivery";

export type Webhook = Partial<WebhookPayloadSettings> & {
  id: string;
  revision: string;
  name: string;
  endpoint: string;
  signingSecret?: string;
  enabled: boolean;
  events: WebhookEvent[];
};

type Settings = { siteId: string; webhooks: Webhook[] };
type DeliveryState = { lastDelivery: DeliveryStatus; failures: number };
const localState = new MemoryFolderBucket();
const ROOT = ".folder/webhooks";
const stateBucket = () => getBlobBinding() ?? localState;
const stateKey = (hook: Webhook) => `${ROOT}/state/${hook.id}/${hook.revision}.json`;

export async function readWebhooks() {
  return await getJson<Settings>(keys.webhooks()) ?? { siteId: "", webhooks: [] };
}

export async function deliveryState(hook: Webhook) {
  return (await readJson<DeliveryState>(stateBucket(), stateKey(hook)))?.value;
}

export function eligible(hook: Webhook, event: WebhookEvent, state?: DeliveryState) {
  return hook.enabled && hook.events.includes(event) && (state?.failures ?? 0) < FAILURE_THRESHOLD;
}

export async function webhookView(hook: Webhook): Promise<WebhookView> {
  const state = await deliveryState(hook);
  return {
    id: hook.id, name: hook.name, enabled: hook.enabled, events: hook.events,
    autoDisabled: (state?.failures ?? 0) >= FAILURE_THRESHOLD,
    lastDelivery: state?.lastDelivery ?? null,
  };
}

export async function decryptTarget(hook: Webhook) {
  const [url, secret] = await Promise.all([
    decryptSecret(hook.endpoint),
    hook.signingSecret ? decryptSecret(hook.signingSecret) : "",
  ]);
  return {
    url, secret,
    payloadFormat: hook.payloadFormat ?? "event",
    titleTemplate: hook.titleTemplate || DEFAULT_WEBHOOK_TEMPLATES.titleTemplate,
    bodyTemplate: hook.bodyTemplate || DEFAULT_WEBHOOK_TEMPLATES.bodyTemplate,
  };
}

export async function webhookDetails(hook: Webhook): Promise<WebhookDetails> {
  const [view, target] = await Promise.all([webhookView(hook), decryptTarget(hook)]);
  return { ...view, ...target };
}

// Queue redelivery cannot claim the same event twice, even across isolates.
export async function claimDelivery(hook: Webhook, eventId: string) {
  const key = `${ROOT}/claims/${hook.id}/${encodeURIComponent(eventId)}.json`;
  return Boolean(await putJson(stateBucket(), key, { claimedAt: Date.now() }, "*"));
}

// KV only stores settings. R2 holds the latest result and the exact streak
// across isolates, together in one conditional write per finished delivery.
export async function recordDelivery(hook: Webhook, lastDelivery: DeliveryStatus, test: boolean) {
  await mutateJson<DeliveryState>(stateBucket(), stateKey(hook), current => {
    const count = current?.value.failures ?? 0;
    return {
      create: !current,
      value: {
        lastDelivery: current && current.value.lastDelivery.time > lastDelivery.time
          ? current.value.lastDelivery : lastDelivery,
        failures: test || count >= FAILURE_THRESHOLD ? count : lastDelivery.ok ? 0 : count + 1,
      },
    };
  });
}

// Keep read-modify-write settings requests ordered within this process.
let pendingEdit: Promise<unknown> = Promise.resolve();
export function editWebhooks(edit: (hooks: Webhook[]) => Promise<Webhook[]>) {
  const result = pendingEdit.then(async () => {
    const settings = await readWebhooks();
    const webhooks = await edit(settings.webhooks);
    if (webhooks === settings.webhooks) return settings;
    const updated = { siteId: settings.siteId || crypto.randomUUID(), webhooks };
    await setJson(keys.webhooks(), updated);
    return updated;
  });
  pendingEdit = result.catch(() => {});
  return result;
}

export async function saveWebhook(hooks: Webhook[], id: string | undefined, input: unknown) {
  const previous = id ? requireWebhook(hooks, id) : undefined;
  if (!previous && hooks.length >= MAX_WEBHOOKS) {
    throw createError({ status: 400, message: "Webhook limit reached" });
  }
  const body = input as Record<string, unknown> | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const url = typeof body?.url === "string" ? body.url.trim() : "";
  const secret = body?.secret ?? "";
  const events = body?.events;
  const { payloadFormat = previous?.payloadFormat ?? "event",
    titleTemplate = previous?.titleTemplate ?? "",
    bodyTemplate = previous?.bodyTemplate ?? "",
  } = body ?? {};
  if (!name || name.length > 120 || !url || url.length > 2048 || typeof secret !== "string" || secret.length > 512
    || typeof body?.enabled !== "boolean" || !Array.isArray(events) || !events.length
    || (payloadFormat !== "event" && payloadFormat !== "title-body")
    || typeof titleTemplate !== "string" || titleTemplate.length > MAX_WEBHOOK_TEMPLATE_LENGTH
    || typeof bodyTemplate !== "string" || bodyTemplate.length > MAX_WEBHOOK_TEMPLATE_LENGTH
    || events.length > WEBHOOK_EVENTS.length || events.some(event => !WEBHOOK_EVENTS.includes(event))) {
    throw createError({ status: 400, message: "Invalid webhook settings" });
  }
  let endpoint: string;
  try {
    endpoint = (await validateWebhookUrl(url)).href;
  } catch (error) {
    const detail = error instanceof UnsafeUrlError && error.message ? `: ${error.message}` : "";
    throw createError({ status: 400, message: `Use a public HTTPS webhook URL${detail}` });
  }
  const oldTarget = previous ? await decryptTarget(previous) : undefined;
  const sameTarget = oldTarget?.url === endpoint && oldTarget.secret === secret;
  const next: Webhook = {
    id: previous?.id ?? crypto.randomUUID(),
    revision: previous && sameTarget ? previous.revision : crypto.randomUUID(),
    payloadFormat,
    titleTemplate: titleTemplate.trim() ? titleTemplate : undefined,
    bodyTemplate: bodyTemplate.trim() ? bodyTemplate : undefined,
    name, enabled: body.enabled, events: [...new Set<WebhookEvent>(events)],
    endpoint: sameTarget && previous ? previous.endpoint : await encryptSecret(endpoint),
    signingSecret: secret ? (sameTarget && previous ? previous.signingSecret : await encryptSecret(secret)) : undefined,
  };
  return previous ? hooks.map(hook => hook.id === id ? next : hook) : [...hooks, next];
}

export function requireWebhook(hooks: Webhook[], id: string) {
  const hook = hooks.find(item => item.id === id);
  if (!hook) throw createError({ status: 404, message: "Webhook not found" });
  return hook;
}
