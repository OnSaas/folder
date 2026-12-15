import { requestDeadLetterReplay } from "../../sync/dead-letters";

export default defineEventHandler(async (event) => {
  const body = await readBody<{ id?: unknown }>(event);
  const id = body?.id;
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    throw createError({ status: 400, message: "无效的死信 ID" });
  }
  const status = await requestDeadLetterReplay(id);
  if (status === "missing") throw createError({ status: 404, message: "找不到死信" });
  if (status === "conflict") throw createError({ status: 409, message: "任务配置或运行已变化，需人工处理" });
  if (status === "unavailable") throw createError({ status: 503, message: "重放需要 D1 绑定" });
  if (status === "pending") setResponseStatus(event, 202);
  return { id, status };
});
