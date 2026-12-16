import { readSyncDefaults } from "~~/server/utils/sync-defaults-store";

export default defineEventHandler(() => readSyncDefaults());
