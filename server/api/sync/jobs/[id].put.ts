import { updateSyncJob } from "~~/server/services/sync-jobs";

export default defineEventHandler(async event => updateSyncJob(getRouterParam(event, "id") || "", await readBody(event)));
