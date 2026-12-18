export function driverError(status: number, message: string): never {
  if (typeof createError === "function") {
    throw createError({ status, message });
  }
  const err = new Error(message) as Error & { statusCode?: number };
  err.statusCode = status;
  throw err;
}

export function joinKey(prefix: string, path: string) {
  const root = String(prefix || "").replace(/^\/+|\/+$/g, "");
  const rest = String(path || "").replace(/^\/+/, "");
  if (!root) return rest;
  if (!rest) return root;
  return `${root}/${rest}`;
}

export function encodeKey(key: string) {
  return key
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
}

export type UploadBody = ReadableStream<Uint8Array> | ArrayBuffer | Uint8Array;

export const SIMPLE_UPLOAD_LIMIT = 4 * 1024 * 1024;
// An 8 MiB buffer can briefly coexist with its previous allocation and an input chunk.
// This leaves room for concurrent requests and application state in a 128 MiB Worker.
export const BUFFERED_UPLOAD_LIMIT = 8 * 1024 * 1024;

export function uploadSize(body: UploadBody, declared?: number) {
  if (!(body instanceof ReadableStream)) return body.byteLength;
  return declared !== undefined && Number.isSafeInteger(declared) && declared >= 0 ? declared : undefined;
}

function checkBufferLimit(size: number) {
  if (size > BUFFERED_UPLOAD_LIMIT) driverError(413, "Buffered uploads are limited to 8 MiB");
}

export async function toBytes(body: UploadBody, declared?: number) {
  const size = uploadSize(body, declared);
  if (size !== undefined && size > BUFFERED_UPLOAD_LIMIT) {
    if (body instanceof ReadableStream) void body.cancel().catch(() => {});
    checkBufferLimit(size);
  }
  if (!(body instanceof ReadableStream)) return body instanceof Uint8Array ? body : new Uint8Array(body);
  const reader = body.getReader();
  let buffer = new Uint8Array(size ?? 0);
  let length = 0;
  let ended = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        ended = true;
        break;
      }
      const nextLength = length + value.byteLength;
      checkBufferLimit(nextLength);
      if (nextLength > buffer.byteLength) {
        const grown = new Uint8Array(Math.min(BUFFERED_UPLOAD_LIMIT, Math.max(nextLength, buffer.byteLength * 2)));
        grown.set(buffer);
        buffer = grown;
      }
      buffer.set(value, length);
      length = nextLength;
    }
    return buffer.subarray(0, length);
  } finally {
    if (!ended) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function isUnsupportedStream(error: unknown) {
  return error instanceof TypeError && /stream|duplex/i.test(error.message);
}

export async function putWithLength<T>(
  body: UploadBody,
  declared: number | undefined,
  send: (body: BodyInit, size: number, duplex?: "half") => Promise<T>,
) {
  const size = uploadSize(body, declared);
  if (!(body instanceof ReadableStream)) return send(body as BodyInit, body.byteLength);
  const FixedLength = (globalThis as typeof globalThis & {
    FixedLengthStream?: new (length: number) => TransformStream<Uint8Array, Uint8Array>;
  }).FixedLengthStream;
  // Workers can start the fixed-length pipe before fetch rejects, so keep small bodies replayable.
  const bufferBelow = FixedLength ? BUFFERED_UPLOAD_LIMIT : SIMPLE_UPLOAD_LIMIT;
  if (size === undefined || size <= bufferBelow) {
    const bytes = await toBytes(body, size);
    return send(bytes as BodyInit, bytes.byteLength);
  }

  const abort = new AbortController();
  const reader = body.getReader();
  let started = false;
  let released = false;
  let remaining = size;
  const source = new ReadableStream<Uint8Array>({
    async pull(controller) {
      started = true;
      const { done, value } = await reader.read();
      if (done) {
        if (remaining !== 0) driverError(400, "Upload size does not match the declared size");
        controller.close();
        return;
      }
      remaining -= value.byteLength;
      if (remaining < 0) driverError(400, "Upload size does not match the declared size");
      controller.enqueue(value);
    },
  }, { highWaterMark: 0 });

  try {
    // Workers derive Content-Length from FixedLengthStream. Node uses the explicit header.
    const fixed = FixedLength ? new FixedLength(size) : undefined;
    if (fixed) void source.pipeTo(fixed.writable, { signal: abort.signal }).catch(() => {});
    return await send((fixed?.readable || source) as BodyInit, size, "half");
  } catch (error) {
    if (started || !isUnsupportedStream(error)) throw error;
    abort.abort();
    reader.releaseLock();
    released = true;
    const bytes = await toBytes(body, size);
    return send(bytes as BodyInit, bytes.byteLength);
  } finally {
    abort.abort();
    if (!released) {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

export async function* uploadChunks(body: UploadBody, size: number, chunkSize: number) {
  const reader = body instanceof ReadableStream ? body.getReader() : undefined;
  const bytes = body instanceof ArrayBuffer ? new Uint8Array(body) : body;
  const empty = new Uint8Array(0);
  let pending = empty;
  let done = false;
  try {
    for (let offset = 0; offset < size;) {
      const length = Math.min(chunkSize, size - offset);
      let chunk: Uint8Array;
      if (!reader) {
        chunk = (bytes as Uint8Array).subarray(offset, offset + length);
      } else {
        chunk = new Uint8Array(length);
        for (let written = 0; written < length;) {
          if (!pending.byteLength) {
            const next = await reader.read();
            if (next.done) driverError(400, "Upload size does not match the declared size");
            pending = next.value;
          }
          const take = Math.min(pending.byteLength, length - written);
          chunk.set(pending.subarray(0, take), written);
          pending = take === pending.byteLength ? empty : pending.subarray(take);
          written += take;
        }
        if (offset + length === size) {
          if (pending.byteLength) driverError(400, "Upload size does not match the declared size");
          for (;;) {
            const next = await reader.read();
            if (next.done) break;
            if (next.value.byteLength) driverError(400, "Upload size does not match the declared size");
          }
          done = true;
        }
      }
      yield { offset, chunk };
      offset += length;
    }
  } finally {
    if (reader) {
      if (!done) void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

export function uploadBackoff(attempt: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, 200 * 2 ** attempt));
}

export function bytesToStream(bytes: Uint8Array) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

export function xmlLocal(xml: string, name: string) {
  const re = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, "i");
  const match = xml.match(re);
  return match ? match[1].trim() : "";
}

export function xmlLocals(xml: string, name: string) {
  const re = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, "gi");
  return [...xml.matchAll(re)].map((m) => m[1].trim());
}

export function formBody(data: Record<string, string>) {
  return new URLSearchParams(data).toString();
}
