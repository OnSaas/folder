import { deliver, testNotification } from "../../../notifications/delivery";
import { decryptTarget, editWebhooks, readWebhooks, recordDelivery, requireWebhook, saveWebhook, webhookDetails, webhookView } from "../../../notifications/store";

export default defineEventHandler(async event => {
  setResponseHeader(event, "Cache-Control", "no-store");
  const id = getRouterParam(event, "id") || "";
  const method = getMethod(event);
  if (method === "GET") return webhookDetails(requireWebhook((await readWebhooks()).webhooks, id));
  if (method === "POST") {
    const { siteId, webhooks } = await readWebhooks();
    const hook = requireWebhook(webhooks, id);
    const target = await decryptTarget(hook);
    const status = await deliver(target, testNotification(target.payloadFormat), siteId, { test: true });
    await recordDelivery(hook, status, true);
    return status;
  }

  const body = method === "PUT" || method === "PATCH" ? await readBody(event) : undefined;
  const { webhooks } = await editWebhooks(async hooks => {
    const hook = requireWebhook(hooks, id);
    if (method === "PUT") return saveWebhook(hooks, id, body);
    if (method === "DELETE") return hooks.filter(row => row.id !== id);
    if (method === "PATCH" && typeof body?.enabled === "boolean") {
      const current = await webhookView(hook);
      const reset = body.enabled && current.autoDisabled;
      if (!reset && hook.enabled === body.enabled) return hooks;
      const updated = {
        ...hook, enabled: body.enabled, revision: reset ? crypto.randomUUID() : hook.revision,
      };
      return hooks.map(row => row.id === id ? updated : row);
    }
    throw createError({ status: 405, message: "Unsupported webhook action" });
  });
  return { webhooks: await Promise.all(webhooks.map(webhookView)) };
});
