import { runManualSync } from "~~/server/services/sync-jobs";

export default defineEventHandler(async event => runManualSync(getRouterParam(event, "id") || "", await readBody(event)));
