import { changeRetentionRule, listRetentionRules } from "../../utils/retention";
import { retentionApi } from "../../utils/retention-api";

export default defineEventHandler(event => retentionApi(event, async (bucket) => {
  await changeRetentionRule(bucket, await readBody(event) ?? {}, null);
  return listRetentionRules(bucket);
}));
