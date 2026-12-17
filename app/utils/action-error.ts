export function actionErrorMessage(error: unknown, fallback: string): string {
  const response = error as {
    data?: { message?: unknown; statusMessage?: unknown };
    statusMessage?: unknown;
  } | null;
  const messages = [response?.data?.message, response?.data?.statusMessage, response?.statusMessage];
  return messages.find((message): message is string => typeof message === "string" && !!message.trim()) ?? fallback;
}
