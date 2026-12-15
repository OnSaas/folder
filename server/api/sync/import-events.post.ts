import { requireSyncStore, getD1Binding } from "../../sync/runtime";
import { importLegacyFileEvents } from "../../utils/file-events";

export default defineEventHandler(async () => {
  requireSyncStore();
  if (!getD1Binding()) throw createError({ status: 503, message: "导入文件事件需要 D1 绑定" });
  return { scanned: await importLegacyFileEvents() };
});
