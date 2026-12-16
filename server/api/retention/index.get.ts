import { listRetentionRules } from "../../utils/retention";
import { retentionApi } from "../../utils/retention-api";

export default defineEventHandler(event => retentionApi(event, listRetentionRules));
