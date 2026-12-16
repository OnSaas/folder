import { executeRetention } from "../../utils/retention";
import { retentionApi } from "../../utils/retention-api";

export default defineEventHandler(event => retentionApi(event, async (bucket) =>
  executeRetention(bucket, await readBody(event) ?? {})
));
