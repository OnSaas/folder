import { removeActivityRecord } from "~~/server/sync/transfer-records";

export default defineEventHandler(event => removeActivityRecord(getRouterParam(event, "id") || ""));
