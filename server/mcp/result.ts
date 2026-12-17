import type { BackgroundTask } from "../utils/background";
import type { ToolName } from "./catalog";
import type { BucketRecord, UserRecord } from "../storage/types";

export class InputError extends Error {}
export class ToolError extends Error {}

export type ToolContext = { bucket: BucketRecord; user: UserRecord; origin: string; schedule?: BackgroundTask };

// The catalog validates the arguments before any handler runs.
export type ToolHandlers = Record<ToolName, (
  context: ToolContext, args: Record<string, any>
) => unknown | Promise<unknown>>;

export function page<T>(rows: T[], { offset = 0, limit = 50 }: { offset?: number; limit?: number }) {
  const end = offset + limit;
  return { items: rows.slice(offset, end), nextOffset: end < rows.length ? end : null };
}
