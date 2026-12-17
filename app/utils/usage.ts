export function usageRatio(used: number | null | undefined, total: number | null | undefined): number | null {
  if (used == null || !Number.isFinite(used) || total == null || !Number.isFinite(total) || total <= 0) {
    return null;
  }
  return Math.max(0, Math.min(100, (used / total) * 100));
}

export function formatUsagePercent(used: number, limit: number): string {
  const percent = usageRatio(used, limit);
  if (!percent) return "0%";
  if (percent < 1) return "<1%";
  return `${Math.round(percent)}%`;
}
