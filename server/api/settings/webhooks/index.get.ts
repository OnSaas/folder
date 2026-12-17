import { readWebhooks, webhookView } from "../../../notifications/store";

export default defineEventHandler(async event => {
  setResponseHeader(event, "Cache-Control", "no-store");
  return { webhooks: await Promise.all((await readWebhooks()).webhooks.map(webhookView)) };
});
