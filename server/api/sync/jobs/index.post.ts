import { createSyncJob } from "~~/server/services/sync-jobs";

export default defineEventHandler(async event => createSyncJob(await readBody(event)));
