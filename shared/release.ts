export function normalizeRelease({
  appVersion,
  appCommit,
  appDeployedAt,
}: {
  appVersion?: string;
  appCommit?: string;
  appDeployedAt?: string;
}) {
  return {
    version: appVersion && /^\d{2}\.\d{2}\.\d{2}\.\d+$/.test(appVersion) ? appVersion : "dev",
    commit: appCommit || "dev",
    deployedAt: appDeployedAt || null,
  };
}
