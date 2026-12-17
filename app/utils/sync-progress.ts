export type SyncProgressStats = {
  scanned?: number;
  copied?: number;
  skipped?: number;
  deleted?: number;
  failed?: number;
  bytes?: number;
  totalFiles?: number;
  totalBytes?: number;
};

export type SyncProgressInput = {
  status?: string | null;
  phase?: string | null;
  stats?: SyncProgressStats | null;
};

export type SyncProgressModel = {
  indeterminate: boolean;
  percent: number | null;
  copied: number;
  bytes: number;
  failed: number;
  skipped: number;
  discovered: number;
  totalFiles: number | null;
  totalBytes: number | null;
  state: "queued" | "scanning" | "running" | "done" | "failed" | "cancelled";
};

function amount(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function clampPercent(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function syncProgress(input: SyncProgressInput): SyncProgressModel {
  const stats = input.stats ?? {};
  const status = input.status ?? "";
  const phase = input.phase ?? "";
  const copied = amount(stats.copied);
  const bytes = amount(stats.bytes);
  const failed = amount(stats.failed);
  const skipped = amount(stats.skipped);
  const discovered = amount(stats.scanned);
  const base = { copied, bytes, failed, skipped, discovered };

  if (status === "queued") {
    return { ...base, indeterminate: true, percent: null, totalFiles: null, totalBytes: null, state: "queued" };
  }

  const active = status === "running";
  if (active && (phase === "scan" || !phase)) {
    return { ...base, indeterminate: true, percent: null, totalFiles: null, totalBytes: null, state: "scanning" };
  }

  const totalBytes = amount(stats.totalBytes) > 0 ? amount(stats.totalBytes) : null;
  const declaredFiles = amount(stats.totalFiles);
  const scannedTotal = phase !== "scan" && discovered > 0 ? discovered : 0;
  const totalFiles = declaredFiles > 0 ? declaredFiles : scannedTotal > 0 ? scannedTotal : null;

  let percent: number;
  if (status === "success") {
    percent = 100;
  } else if (totalBytes != null) {
    percent = clampPercent((bytes / totalBytes) * 100);
  } else if (totalFiles != null) {
    percent = clampPercent((copied / totalFiles) * 100);
  } else if (active) {
    return { ...base, indeterminate: true, percent: null, totalFiles, totalBytes, state: "running" };
  } else {
    percent = 0;
  }

  const state = status === "success"
    ? "done"
    : status === "cancelled" || status === "paused"
      ? "cancelled"
      : active ? "running" : "failed";
  return { ...base, indeterminate: false, percent, totalFiles, totalBytes, state };
}
