import { removeTransferRecord } from "~~/server/sync/transfer-records";

export default defineEventHandler(event => removeTransferRecord(getRouterParam(event, "id") || ""));
