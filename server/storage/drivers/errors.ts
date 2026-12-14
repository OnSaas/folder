export type DriverErrorHint =
  | "credentials"
  | "bucket"
  | "permission"
  | "cors"
  | "unreachable";

const PATTERNS: Array<[DriverErrorHint, RegExp]> = [
  ["cors", /CORS|Failed to fetch|NetworkError|Load failed/i],
  ["permission", /AccessDenied|Forbidden|permission/i],
  ["credentials", /SignatureDoesNotMatch|InvalidAccessKeyId|Unauthorized|401/i],
  ["bucket", /NoSuchBucket|BucketNotFound|404/i],
];

export function driverErrorHint(err: unknown): DriverErrorHint {
  const message = err instanceof Error ? err.message : String(err ?? "");
  for (const [hint, pattern] of PATTERNS) {
    if (pattern.test(message)) return hint;
  }
  return "unreachable";
}
