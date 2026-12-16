export const MAX_RETENTION_COUNT = 1000;

export function validRetentionCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_RETENTION_COUNT;
}

export type RetentionItem = { id: string; name: string; size: number; updatedAt: number };
export type RetentionResult = { kept: number; items: RetentionItem[]; count: number; failed: number };
export type RetentionRule = {
  folderId: string;
  path: string;
  keep: number;
  enabled: boolean;
  available: boolean;
  unavailableReason?: "trashed" | "missing" | "other";
  lastRun?: { at: number; count: number; failed: number };
};
