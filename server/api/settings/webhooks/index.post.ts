import { editWebhooks, saveWebhook, webhookView } from "../../../notifications/store";

export default defineEventHandler(async event => {
  const body = await readBody(event);
  const { webhooks } = await editWebhooks(hooks => saveWebhook(hooks, undefined, body));
  return { webhooks: await Promise.all(webhooks.map(webhookView)) };
});
