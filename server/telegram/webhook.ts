export const MAX_UPDATE_BYTES = 64 * 1024;

export async function readUpdate(stream: ReadableStream<Uint8Array> | undefined, length?: string) {
  if (!stream || (length && Number(length) > MAX_UPDATE_BYTES)) return null;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode()) as unknown;
      const chunk = typeof value === "string" ? new TextEncoder().encode(value) : value;
      bytes += chunk.byteLength;
      if (bytes > MAX_UPDATE_BYTES) {
        void reader.cancel().catch(() => {});
        return null;
      }
      text += decoder.decode(chunk, { stream: true });
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
