const genericServerMessages = new Set([
  "internal server error",
  "not implemented",
  "bad gateway",
  "service unavailable",
  "gateway timeout",
  "http version not supported",
  "unknown error",
  "worker exceeded resource limits",
  "worker exceeded cpu time limit",
]);

export function actionErrorMessage(error: unknown, fallback: string, serverFallback = fallback): string {
  const response = error as {
    data?: { message?: unknown; statusMessage?: unknown; statusCode?: number; status?: number };
    statusMessage?: unknown;
    statusCode?: number;
    status?: number;
  } | null;
  const status = response?.statusCode ?? response?.status ?? response?.data?.statusCode ?? response?.data?.status;
  const serverError = typeof status === "number" && status >= 500 && status < 600;
  const messages = [response?.data?.message, response?.data?.statusMessage, response?.statusMessage];
  const message = messages.find((value): value is string => {
    if (typeof value !== "string" || !value.trim()) return false;
    return !serverError || (!genericServerMessages.has(value.trim().toLowerCase()) && !/[\r\n]/.test(value));
  });
  return message ?? (serverError ? serverFallback : fallback);
}
