import type { FolderBucket, FolderBody, FolderHead, FolderPutOptions, FolderPutResult } from "./r2-bucket";

type Entry = { body: string; etag: string; httpEtag: string; uploaded: Date; httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> };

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

  async get(key: string, options?: { onlyIf: { etagDoesNotMatch: string } }): Promise<FolderBody | null> {
    const entry = this.objects.get(key);
    if (!entry) return null;
    if (options?.onlyIf.etagDoesNotMatch === entry.etag) return this.metadata(key, entry);
    const body = entry.body;
    return {
      key,
      ...this.metadata(key, entry),
      text: async () => body,
      arrayBuffer: async () => new TextEncoder().encode(body).buffer as ArrayBuffer,
    };
  }

  private metadata(key: string, entry: Entry): FolderHead {
    return { key, etag: entry.etag, httpEtag: entry.httpEtag,
      size: new TextEncoder().encode(entry.body).byteLength, uploaded: entry.uploaded,
      httpMetadata: entry.httpMetadata, customMetadata: entry.customMetadata };
  }

  async head(key: string): Promise<FolderHead | null> {
    const entry = this.objects.get(key);
    if (!entry) return null;
    return this.metadata(key, entry);
  }

  async put(key: string, value: string | ArrayBuffer | Uint8Array, options?: FolderPutOptions): Promise<FolderPutResult | null> {
    const failure = this.failures.find(item => item.left > 0 && item.match(key));
    if (failure) {
      failure.left -= 1;
      throw new Error("outbox fault");
    }
    const current = this.objects.get(key);
    const onlyIf = options?.onlyIf;
    if (onlyIf) {
      const none = onlyIf.etagDoesNotMatch;
      const match = onlyIf.etagMatches;
      if (none === "*" && current) return null;
      if (match && (!current || current.etag !== match)) return null;
    }
    const httpEtag = this.nextEtag();
    const body = typeof value === "string" ? value : new TextDecoder().decode(value);
    const entry = { body, etag: httpEtag.slice(1, -1), httpEtag, uploaded: new Date(), httpMetadata: options?.httpMetadata, customMetadata: options?.customMetadata };
    this.objects.set(key, entry);
    return this.metadata(key, entry);
  }

  async delete(key: string | string[]): Promise<void> {
    const keys = Array.isArray(key) ? key : [key];
    for (const item of keys) this.objects.delete(item);
  }

  async list(options?: { prefix?: string; cursor?: string; startAfter?: string; limit?: number; include?: string[]; delimiter?: string }) {
    const prefix = options?.prefix ?? "";
    const limit = options?.limit ?? 1000;
    const keys = [...this.objects.keys()]
      .filter(key => key.startsWith(prefix))
      .filter(key => options?.startAfter === undefined || key > options.startAfter)
      .filter(key => !options?.delimiter || !key.slice(prefix.length).includes(options.delimiter))
      .sort();
    const next = options?.cursor ? keys.findIndex(key => key > options.cursor!) : 0;
    const start = next < 0 ? keys.length : next;
    const slice = keys.slice(Math.max(0, start), Math.max(0, start) + limit);
    const truncated = Math.max(0, start) + limit < keys.length;
    return {
      objects: slice.map(key => {
        const entry = this.objects.get(key)!;
        const metadata = this.metadata(key, entry);
        if (!options?.include?.includes("customMetadata")) delete metadata.customMetadata;
        return metadata;
      }),
      truncated,
      cursor: truncated ? slice[slice.length - 1] : undefined,
    };
  }
}
