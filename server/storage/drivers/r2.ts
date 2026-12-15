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
  handleMultipartUpload?: (event: unknown) => Promise<any>;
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

export class R2Driver implements StorageDriver {
  readonly id: string;
  readonly type = "r2" as const;
  readonly caps = caps;
  private blob: BlobBackend;

  constructor(id = "primary", blob?: BlobBackend) {
    this.id = id;
    this.blob = blob ?? defaultBlob();
  }

  async head(path: string): Promise<ObjectMeta | null> {
    let meta: Awaited<ReturnType<BlobBackend["head"]>>;
    try {
      meta = await this.blob.head(path);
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

  async get(path: string) {
    const body = await this.blob.get(path);
    if (!body) return null;
    const meta = (await this.head(path)) || {
      path,
      size: await sizeOf(body),
      updatedAt: Date.now(),
    };
    return { body: await toStream(body), meta };
  }

  async put(
    path: string,
    body: ReadableStream | ArrayBuffer | Uint8Array,
    opts: { contentType?: string; size?: number }
  ) {
    const FixedLength = (globalThis as {
      FixedLengthStream?: new (length: number) => TransformStream<Uint8Array, Uint8Array>;
    }).FixedLengthStream;
    if (body instanceof ReadableStream && FixedLength && opts.size !== undefined) {
      const pair = new FixedLength(opts.size);
      const controller = new AbortController();
      const copying = body.pipeTo(pair.writable, { signal: controller.signal });
      try {
        await Promise.all([copying, this.blob.put(path, pair.readable, { contentType: opts.contentType })]);
      } finally {
        controller.abort();
      }
    } else {
      await this.blob.put(path, body, { contentType: opts.contentType });
    }
    return (
      (await this.head(path)) || {
        path,
        size: opts.size || 0,
        contentType: opts.contentType,
        updatedAt: Date.now(),
      }
    );
  }

  async delete(path: string) {
    await this.blob.del(path);
  }

  async move(from: string, to: string) {
    const src = await this.blob.get(from);
    if (!src) return;
    await this.blob.put(to, src);
    await this.blob.del(from);
  }

  async copy(from: string, to: string) {
    const src = await this.blob.get(from);
    if (!src) return;
    await this.blob.put(to, src);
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

  serve(event: unknown, path: string) {
    if (!this.blob.serve) {
      throw new Error("Blob serve is not available");
    }
    return this.blob.serve(event, path);
  }

  handleMultipartUpload(event: unknown) {
    if (!this.blob.handleMultipartUpload) {
      throw new Error("Multipart upload is not available");
    }
    return this.blob.handleMultipartUpload(event);
  }
}
