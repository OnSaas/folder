import type { FolderBucket, FolderBody, FolderHead, FolderPutResult } from "./r2-bucket";

type Entry = { body: string; etag: string; httpEtag: string };

/**
 * In-memory R2 binding. Conditional puts return null instead of writing, and
 * every successful write changes the etag.
 */
export class MemoryFolderBucket implements FolderBucket {
  private objects = new Map<string, Entry>();
  private seq = 0;
  private failures: { match: (key: string) => boolean; left: number }[] = [];

  failNext(match: (key: string) => boolean, times = 1) {
    this.failures.push({ match, left: times });
  }

  private nextEtag(): string {
    this.seq += 1;
    const httpEtag = `"${this.seq.toString(16)}"`;
    return httpEtag;
  }

  async get(key: string): Promise<FolderBody | null> {
    const entry = this.objects.get(key);
    if (!entry) return null;
    const body = entry.body;
    return {
      key,
      etag: entry.etag,
      httpEtag: entry.httpEtag,
      size: body.length,
      text: async () => body,
      arrayBuffer: async () => new TextEncoder().encode(body).buffer as ArrayBuffer,
    };
  }

  async head(key: string): Promise<FolderHead | null> {
    const entry = this.objects.get(key);
    if (!entry) return null;
    return { key, etag: entry.etag, httpEtag: entry.httpEtag, size: entry.body.length };
  }

  async put(key: string, value: string | ArrayBuffer | Uint8Array, options?: {
    onlyIf?: Headers;
    httpMetadata?: { contentType?: string };
  }): Promise<FolderPutResult | null> {
    const failure = this.failures.find(item => item.left > 0 && item.match(key));
    if (failure) {
      failure.left -= 1;
      throw new Error("outbox fault");
    }
    const current = this.objects.get(key);
    const onlyIf = options?.onlyIf;
    if (onlyIf) {
      const none = onlyIf.get("If-None-Match");
      const match = onlyIf.get("If-Match");
      if (none === "*" && current) return null;
      if (match && (!current || current.httpEtag !== match)) return null;
    }
    const httpEtag = this.nextEtag();
    const body = typeof value === "string" ? value : new TextDecoder().decode(value);
    this.objects.set(key, { body, etag: httpEtag.slice(1, -1), httpEtag });
    return { etag: httpEtag.slice(1, -1), httpEtag, size: body.length, uploaded: new Date() };
  }

  async delete(key: string | string[]): Promise<void> {
    const keys = Array.isArray(key) ? key : [key];
    for (const item of keys) this.objects.delete(item);
  }

  async list(options?: { prefix?: string; cursor?: string; limit?: number }) {
    const prefix = options?.prefix ?? "";
    const limit = options?.limit ?? 1000;
    const keys = [...this.objects.keys()].filter(key => key.startsWith(prefix)).sort();
    const start = options?.cursor ? keys.findIndex(key => key > options.cursor!) : 0;
    const slice = keys.slice(Math.max(0, start), Math.max(0, start) + limit);
    const truncated = Math.max(0, start) + limit < keys.length;
    return {
      objects: slice.map(key => {
        const entry = this.objects.get(key)!;
        return { key, etag: entry.etag, httpEtag: entry.httpEtag, size: entry.body.length };
      }),
      truncated,
      cursor: truncated ? slice[slice.length - 1] : undefined,
    };
  }
}
