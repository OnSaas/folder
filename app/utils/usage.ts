export function formatUsagePercent(used: number, limit: number): string {
  if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0 || used <= 0) {
    return "0%";
  }
  const percent = Math.min(100, (used / limit) * 100);
  if (percent < 1) return "<1%";
  return `${Math.round(percent)}%`;
}
