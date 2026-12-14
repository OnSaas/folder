import { listSyncJobs } from "~~/server/sync/service";

export default defineEventHandler(async () => {
  return listSyncJobs();
});
