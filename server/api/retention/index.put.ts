import { changeRetentionRule, listRetentionRules } from "../../utils/retention";
import { retentionApi } from "../../utils/retention-api";

export default defineEventHandler(event => retentionApi(event, async (bucket) => {
  const body = await readBody(event) ?? {};
  await changeRetentionRule(bucket, body, body);
  return listRetentionRules(bucket);
}));
