import type { TelegramChat } from "../../shared/telegram";

export const HELP = "Folder 指令\n/help 指令列表\n/status 同步状态\n/sync 同步任务\n/sync <名称或编号> 开始同步\n/usage 存储用量\n/search <关键词> 搜索系统文件";
const BIND_HINT = "请在 Folder 设置生成绑定码，再发送 /bind <绑定码>";
const TIME = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Singapore", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

const statuses: Record<string, string> = {
  success: "已完成", failed: "失败", partial: "部分失败", blocked: "受阻",
  cancelled: "已取消", running: "运行中", queued: "排队中",
};

export const syncStatus = (status: string) => statuses[status] ?? status;
export const singaporeTime = (time: number | string) => TIME.format(new Date(time));
export function sizeLabel(bytes?: number | null) {
  if (bytes == null || !Number.isFinite(bytes)) return "未知";
  const mb = bytes >= 1024 * 1024;
  return `${(bytes / (mb ? 1024 * 1024 : 1024)).toFixed(2)} ${mb ? "MB" : "KB"}`;
}

export function parseCommand(text: string) {
  const match = /^\/([a-z]+)(?:@[a-z\d_]+)?(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return match?.[1] ? { name: match[1].toLowerCase(), argument: match[2]?.trim() ?? "" } : null;
}

type Task = { id: string; name: string };
type Services = {
  bind: (code: string, chat: TelegramChat) => Promise<boolean>;
  tasks: () => Promise<Task[]>;
  status: () => Promise<(Task & { last?: { status: string; time: number }; active?: string })[]>;
  run: (id: string) => Promise<"started" | "running" | "unavailable" | "missing">;
  usage: () => Promise<{ name: string; used?: number | null; total?: number | null }[]>;
  search: (keyword: string) => Promise<{ name: string; path: string; size: number; type: string }[]>;
};

type Incoming = { chat: TelegramChat; text: string };

export function readMessage(update: unknown): Incoming | null {
  const { message } = (update ?? {}) as { message?: { text?: unknown; chat?: { id?: number; type?: string; username?: string } } };
  const chat = message?.chat;
  if (typeof message?.text !== "string" || message.text.length > 4096 || chat?.type !== "private"
    || !Number.isSafeInteger(chat.id) || chat.id! <= 0) return null;
  return {
    text: message.text,
    chat: { id: String(chat.id), username: typeof chat.username === "string" ? chat.username.slice(0, 64) : undefined },
  };
}

export async function commandReply({ chat, text }: Incoming, bound: string | undefined, services: Services) {
  const command = parseCommand(text);
  if (command?.argument && (command.name === "bind" || command.name === "start")) {
    return await services.bind(command.argument, chat) ? "Folder 已绑定\n发送 /help 查看指令" : "绑定码无效或已过期";
  }
  if (chat.id !== bound) return BIND_HINT;
  if (command?.name === "help" || command?.name === "start") return HELP;
  if (command?.name === "status") {
    const tasks = await services.status();
    return tasks.map(task => `${task.name}｜${task.active ? syncStatus(task.active) : "空闲"}｜上次：${task.last
      ? `${syncStatus(task.last.status)} ${singaporeTime(task.last.time)}` : "暂无记录"}`).join("\n") || "暂无同步任务";
  }
  if (command?.name === "sync") {
    const tasks = await services.tasks();
    if (!command.argument) {
      return tasks.map((task, index) => `${index + 1}. ${task.name}`).join("\n") || "暂无同步任务";
    }
    const byName = tasks.filter(task => task.name.toLowerCase() === command.argument.toLowerCase());
    const task = /^\d+$/.test(command.argument) ? tasks[Number(command.argument) - 1] : byName[0];
    if (byName.length > 1 && !/^\d+$/.test(command.argument)) return "任务名称重复，请使用编号";
    if (!task) return "未找到同步任务";
    const result = await services.run(task.id);
    return {
      started: `已启动：${task.name}`, running: `任务正在运行：${task.name}`,
      unavailable: `任务当前不可运行：${task.name}`, missing: "未找到同步任务",
    }[result];
  }
  if (command?.name === "usage") {
    return (await services.usage()).map(row => `${row.name}｜${sizeLabel(row.used)} / ${sizeLabel(row.total)}`).join("\n") || "暂无存储";
  }
  if (command?.name === "search") {
    if (!command.argument) return "用法：/search <关键词>";
    const rows = await services.search(command.argument);
    return rows.slice(0, 10).map(row => `${row.name}｜${row.path}｜${row.type === "folder" ? "文件夹" : sizeLabel(row.size)}`).join("\n")
      || "未找到匹配的文件";
  }
  return "发送 /help 查看指令";
}
