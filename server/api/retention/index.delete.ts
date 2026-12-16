import { changeRetentionRule, listRetentionRules } from "../../utils/retention";
import { retentionApi } from "../../utils/retention-api";

export default defineEventHandler(event => retentionApi(event, async (bucket) => {
  // Nitro's Cloudflare adapter does not forward DELETE bodies to H3.
  const request: Request | undefined = event.context._platform?.cloudflare?.request;
  const body = request
    ? await request.json().catch(() => {
      throw createError({ status: 400, message: "Invalid JSON body" });
    })
    : await readBody(event);
  await changeRetentionRule(bucket, body ?? {}, null);
  return listRetentionRules(bucket);
}));
