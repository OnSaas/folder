import { ETAG_RETRY_LIMIT } from "./r2-layout";

export type FolderHead = {
  key?: string;
  etag?: string;
  httpEtag?: string;
  size?: number;
  uploaded?: Date;
  httpMetadata?: { contentType?: string };
  customMetadata?: Record<string, string>;
};

export type FolderBody = FolderHead & {
  body?: ReadableStream | null;
  text?: () => Promise<string>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
};

export type FolderPutResult = {
  etag?: string;
  httpEtag?: string;
  size?: number;
  uploaded?: Date;
};

export type FolderPutOptions = {
  onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string };
  httpMetadata?: { contentType?: string };
  customMetadata?: Record<string, string>;
};

export type FolderBucket = {
  get(key: string, options?: { onlyIf: { etagDoesNotMatch: string } }): Promise<FolderBody | null>;
  head(key: string): Promise<FolderHead | null>;
  put(key: string, value: string | ArrayBuffer | Uint8Array, options?: FolderPutOptions): Promise<FolderPutResult | null>;
  delete(key: string | string[]): Promise<void>;
  list(options?: { prefix?: string; cursor?: string; startAfter?: string; limit?: number; include?: string[]; delimiter?: string }): Promise<{
    objects: FolderHead[];
    truncated?: boolean;
    cursor?: string;
  }>;
};

export function quotedEtag(obj: { etag?: string; httpEtag?: string } | null | undefined): string {
  const raw = obj?.httpEtag || obj?.etag || "";
  if (!raw) return "";
  return raw.startsWith('"') ? raw : `"${raw}"`;
}

export async function readText(object: FolderBody): Promise<string> {
  if (object.text) return object.text();
  if (object.arrayBuffer) return new TextDecoder().decode(await object.arrayBuffer());
  if (object.body) return new Response(object.body).text();
  return "";
}

export async function readJson<T>(bucket: FolderBucket, key: string): Promise<{ etag: string; value: T } | null> {
  const object = await bucket.get(key);
  if (!object) return null;
  const text = await readText(object);
  if (!text) return null;
  return { etag: quotedEtag(object), value: JSON.parse(text) as T };
}

export async function putJson(
  bucket: FolderBucket,
  key: string,
  value: unknown,
  match: "*" | string,
  customMetadata?: Record<string, string>,
): Promise<string | null> {
  const onlyIf = match === "*"
    ? { etagDoesNotMatch: "*" }
    : { etagMatches: match.replace(/^"|"$/g, "") };
  const result = await bucket.put(key, JSON.stringify(value), {
    onlyIf,
    customMetadata,
    httpMetadata: { contentType: "application/json" },
  });
  if (!result) return null;
  return quotedEtag(result) || match;
}

export async function pause(attempt: number) {
  const delay = 5 + Math.floor(Math.random() * 15) * attempt;
  await new Promise(resolve => setTimeout(resolve, delay));
}

export async function listAll(bucket: FolderBucket, prefix: string, opts?: { include?: string[]; delimiter?: string }): Promise<FolderHead[]> {
  const objects: FolderHead[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor, limit: 1000, ...opts });
    objects.push(...(page.objects ?? []));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return objects;
}

export async function deletePrefix(bucket: FolderBucket, prefix: string) {
  const objects = await listAll(bucket, prefix);
  for (const object of objects) {
    if (object.key) await bucket.delete(object.key);
  }
}

export class SyncStateConflictError extends Error {
  statusCode = 409;
  status = 409;

  constructor(message = "Sync state changed concurrently") {
    super(message);
    this.name = "SyncStateConflictError";
  }
}

/**
 * Read-modify-write with If-Match / If-None-Match. `mutate` returns the next
 * document, "skip" to stop, or "conflict" to fail without another attempt.
 * A null put retries until ETAG_RETRY_LIMIT.
 */
export async function mutateJson<T>(
  bucket: FolderBucket,
  key: string,
  mutate: (current: { etag: string; value: T } | null) => { value: T; create: boolean } | "skip" | "conflict",
  metadata?: (value: T) => Record<string, string>,
): Promise<"ok" | "skip" | "conflict"> {
  for (let attempt = 1; attempt <= ETAG_RETRY_LIMIT; attempt++) {
    const current = await readJson<T>(bucket, key);
    const next = mutate(current);
    if (next === "skip") return "skip";
    if (next === "conflict") return "conflict";
    if (!next.create && !current) return "conflict";
    const written = await putJson(bucket, key, next.value, next.create ? "*" : current!.etag, metadata?.(next.value));
    if (written) return "ok";
    if (attempt < ETAG_RETRY_LIMIT) await pause(attempt);
  }
  throw new SyncStateConflictError();
}
