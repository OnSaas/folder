import { readSyncDefaults } from "~~/server/utils/sync-defaults-store";

// Old path. Reads the new key, and the legacy key when the new one is absent.
export default defineEventHandler(() => readSyncDefaults());
