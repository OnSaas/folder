import { decodeObjectUrlPath } from "../../utils/object-path";
import { cloudflareEnv } from "../../sync/runtime";
import type {
  DriverCaps,
  ObjectMeta,
  StorageDriver,
  UploadPlan,
} from "./types";
import { driverErrorHint } from "./errors";

export type BlobBackend = {
  get: (path: string) => Promise<Blob | ArrayBuffer | Uint8Array | null>;
  put: (
    path: string,
    body: unknown,
    opts?: { contentType?: string }
  ) => Promise<unknown>;
  del: (path: string) => Promise<void>;
  head: (path: string) => Promise<{
    contentType?: string;
    size?: number;
    httpEtag?: string;
    uploadedAt?: string | Date;
  } | null>;
  serve?: (event: unknown, path: string) => Promise<unknown>;
  handleMultipartUpload?: (event: unknown, options?: { prefix: string }) => Promise<any>;
};

const caps: DriverCaps = {
  list: false,
  range: true,
  move: true,
  copy: true,
  mkdir: false,
  presignGet: false,
  presignPut: false,
  multipart: true,
  checksum: true,
  quota: false,
  deltaList: false,
  resumeUpload: false,
};

function defaultBlob(): BlobBackend {
  return hubBlob() as unknown as BlobBackend;
}

// NuxtHub decodes once at its API boundary. Native bindings take literal keys.
function blobPath(path: string): string {
  return path.replace(/%/g, "%25");
}

// Older versions decoded valid escapes before touching R2. Try that mapping
// only after an exact read misses, within the same bucket and namespace.
function legacyBlobPath(path: string) {
  if (!path.includes("%")) return null;
  try {
    const decoded = decodeObjectUrlPath(path);
    if (decoded === path || decoded.split("/")[0] !== path.split("/")[0]) return null;
    if (decoded.split("/").some(part => part === ".folder" || part === ".trash")) return null;
    return decoded;
  } catch {
    return null;
  }
}

function isMissingBlob(err: any) {
  return (
    err?.statusCode === 404 ||
    err?.status === 404 ||
    /^Blob not found$/i.test(String(err?.message ?? err))
  );
}

async function toStream(body: Blob | ArrayBuffer | Uint8Array) {
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    return body.stream();
  }
  const bytes =
    body instanceof Uint8Array ? body : new Uint8Array(body as ArrayBuffer);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function sizeOf(body: Blob | ArrayBuffer | Uint8Array) {
  if (typeof Blob !== "undefined" && body instanceof Blob) return body.size;
  if (body instanceof Uint8Array) return body.byteLength;
  return (body as ArrayBuffer).byteLength;
}

export class MissingSourceObjectError extends Error {
  readonly statusCode = 404;

  constructor(path: string) {
    super(`Source object does not exist: ${path}`);
    this.name = "MissingSourceObjectError";
  }
}

export class R2Driver implements StorageDriver {
  readonly id: string;
  readonly type = "r2" as const;
  readonly caps = caps;
  private blob: BlobBackend;

  constructor(id = "primary", blob?: BlobBackend) {
    this.id = id;
    this.blob = blob ?? defaultBlob();
  }

  async head(path: string, opts?: { legacyRead?: boolean }): Promise<ObjectMeta | null> {
    const current = await this.headExact(path);
    if (current || !opts?.legacyRead) return current;
    const legacy = legacyBlobPath(path);
    const previous = legacy && await this.headExact(legacy);
    return previous ? { ...previous, path } : null;
  }

  private async headExact(path: string): Promise<ObjectMeta | null> {
    const native = cloudflareEnv()?.BLOB as {
      head?(key: string): Promise<{
        version?: string; size: number; httpEtag: string; uploaded: Date;
        httpMetadata?: { contentType?: string };
      } | null>;
    } | undefined;
    if (native?.head) {
      const object = await native.head(path);
      return object ? {
        path, version: object.version, size: object.size, etag: object.httpEtag,
        updatedAt: object.uploaded.getTime(), contentType: object.httpMetadata?.contentType,
      } : null;
    }
    let meta: Awaited<ReturnType<BlobBackend["head"]>>;
    try {
      meta = await this.blob.head(blobPath(path));
    } catch (err) {
      if (isMissingBlob(err)) return null;
      throw err;
    }
    if (!meta) return null;
    const uploaded = meta.uploadedAt
      ? new Date(meta.uploadedAt).getTime()
      : Date.now();
    return {
      path,
      size: meta.size || 0,
      contentType: meta.contentType,
      etag: meta.httpEtag,
      updatedAt: uploaded,
    };
  }

  private async getViaBlob(path: string, range?: { start: number; end: number }) {
    const body = await this.blob.get(blobPath(path));
    if (!body) return null;
    const meta = (await this.headExact(path)) || {
      path,
      size: await sizeOf(body),
      updatedAt: Date.now(),
    };
    const value = range ? body.slice(range.start, range.end + 1) : body;
    return { body: await toStream(value), meta };
  }

  async put(
    path: string,
    body: ReadableStream | ArrayBuffer | Uint8Array,
    opts: { contentType?: string; size?: number },
    expected?: { etag?: string } | null,
  ): Promise<ObjectMeta> {
    const native = cloudflareEnv()?.BLOB as {
      put(key: string, value: unknown, options: {
        httpMetadata: { contentType?: string };
        onlyIf: Headers;
      }): Promise<{ size: number; httpEtag: string; uploaded: Date; version?: string } | null>;
    } | undefined;
    if (expected !== undefined && (!native || (expected && !expected.etag))) {
      throw new Error("目标缺少安全覆盖所需的 R2 版本条件");
    }
    const write = async (value: unknown) => {
      if (expected === undefined) {
        await this.blob.put(blobPath(path), value, { contentType: opts.contentType });
        return undefined;
      }
      const onlyIf = expected
        ? new Headers({ "If-Match": expected.etag! })
        : new Headers({ "If-None-Match": "*" });
      const result = await native!.put(path, value, { onlyIf, httpMetadata: { contentType: opts.contentType } });
      if (!result) throw new Error("目标已变化，需人工处理");
      return { path, size: result.size, etag: result.httpEtag, version: result.version, updatedAt: result.uploaded.getTime(), contentType: opts.contentType };
    };

    const FixedLength = (globalThis as {
      FixedLengthStream?: new (length: number) => TransformStream<Uint8Array, Uint8Array>;
    }).FixedLengthStream;
    let written: ObjectMeta | undefined;
    if (body instanceof ReadableStream && FixedLength && opts.size !== undefined) {
      const pair = new FixedLength(opts.size);
      const controller = new AbortController();
      const copying = body.pipeTo(pair.writable, { signal: controller.signal });
      try {
        [written] = await Promise.all([write(pair.readable), copying]);
      } finally {
        controller.abort();
      }
    } else {
      written = await write(body);
    }
    return written ?? await this.headExact(path) ?? {
      path, size: opts.size || 0, contentType: opts.contentType, updatedAt: Date.now(),
    };
  }

  async get(path: string, opts?: { range?: { start: number; end: number }; legacyRead?: boolean }) {
    const current = await this.getExact(path, opts);
    if (current || !opts?.legacyRead) return current;
    const legacy = legacyBlobPath(path);
    const previous = legacy && await this.getExact(legacy, opts);
    return previous ? { ...previous, meta: { ...previous.meta, path } } : null;
  }

  private async getExact(path: string, opts?: { range?: { start: number; end: number } }) {
    const native = cloudflareEnv()?.BLOB as {
      get(key: string, options?: { range: { offset: number; length: number } }): Promise<{
        body: ReadableStream; size: number; httpEtag: string; uploaded: Date; version?: string;
        httpMetadata?: { contentType?: string };
      } | null>;
    } | undefined;
    const range = opts?.range;
    if (!native) return this.getViaBlob(path, range);
    const object = await native.get(path, range ? {
      range: { offset: range.start, length: range.end - range.start + 1 },
    } : undefined);
    if (!object) return null;
    return {
      body: object.body,
      meta: {
        path, size: object.size, etag: object.httpEtag, version: object.version, updatedAt: object.uploaded.getTime(),
        contentType: object.httpMetadata?.contentType,
      },
    };
  }

  async delete(path: string) {
    await this.blob.del(blobPath(path));
  }

  async move(from: string, to: string) {
    if (from === to) return;
    const source = await this.copyObject(from, to, true);
    const current = await this.headExact(from);
    if (!source || !current || current.etag !== source.etag ||
        current.updatedAt !== source.updatedAt || current.version !== source.version) {
      throw new Error("Source changed during move");
    }
    await this.delete(from);
  }

  async copy(from: string, to: string) {
    if (from !== to) await this.copyObject(from, to, false);
  }

  private async copyObject(from: string, to: string, createOnly: boolean) {
    let source;
    try {
      source = await this.getExact(from);
    } catch (error) {
      if (isMissingBlob(error)) throw new MissingSourceObjectError(from);
      throw error;
    }
    if (!source) throw new MissingSourceObjectError(from);
    const native = cloudflareEnv()?.BLOB;
    const body = native ? source.body : await new Response(source.body).arrayBuffer();
    await this.put(to, body, source.meta, createOnly && native ? null : undefined);
    return source.meta;
  }

  async initUpload(): Promise<UploadPlan> {
    return { kind: "proxy" };
  }

  async checksum(path: string) {
    const meta = await this.head(path);
    return meta?.etag ?? null;
  }

  async test() {
    try {
      await this.head("__folder_probe__");
      return { ok: true };
    } catch (err) {
      return { ok: false, message: driverErrorHint(err) };
    }
  }

  async serve(event: unknown, path: string) {
    if (!this.blob.serve) {
      throw new Error("Blob serve is not available");
    }
    try {
      return await this.blob.serve(event, blobPath(path));
    } catch (error) {
      const legacy = legacyBlobPath(path);
      if (!legacy || !isMissingBlob(error)) throw error;
      return this.blob.serve(event, blobPath(legacy));
    }
  }

  handleMultipartUpload(event: unknown, options?: { prefix: string }) {
    if (!this.blob.handleMultipartUpload) {
      throw new Error("Multipart upload is not available");
    }
    return this.blob.handleMultipartUpload(event, options);
  }
}
