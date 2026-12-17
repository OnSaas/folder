import { testStoredStorage } from "~~/server/services/storage-settings";

export default defineEventHandler(async event => testStoredStorage(getRouterParams(event).id));
