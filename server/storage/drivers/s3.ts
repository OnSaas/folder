import { AwsClient } from "aws4fetch";
import type {
  DriverCaps,
  ObjectMeta,
  StorageDriver,
  UploadPlan,
} from "./types";
import { assertSafeUrl, assertSafeUrlSync, safeFetch, type LookupFn, type SafeUrlOptions } from "../../utils/ssrf";
import { driverErrorHint } from "./errors";

export type S3Options = {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  rootPrefix?: string;
  allowHttp?: boolean;
  lookup?: LookupFn;
};

const caps: DriverCaps = {
  list: true,
  range: true,
  move: true,
  copy: true,
  mkdir: true,
  presignGet: true,
  presignPut: true,
  multipart: true,
  checksum: true,
  quota: false,
  deltaList: false,
  resumeUpload: false,
};

function joinKey(prefix: string, path: string) {
  const root = prefix.replace(/^\/+|\/+$/g, "");
  const rest = path.replace(/^\/+/, "");
  if (!root) return rest;
  if (!rest) return root;
  return `${root}/${rest}`;
}

function encodeKey(key: string) {
  return key.split("/").map(encodeURIComponent).join("/");
}

function xmlText(xml: string, tag: string) {
  const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  if (!match) return "";
  return match[1]
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function xmlAll(xml: string, tag: string) {
  return [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map(
    (m) => m[1]
  );
}

export class S3Driver implements StorageDriver {
  readonly id: string;
  readonly type = "s3" as const;
  readonly caps = caps;
  private opts: S3Options;
  private client: AwsClient;
  private fetchImpl: typeof fetch;
  private safeOpts: SafeUrlOptions;

  constructor(id: string, opts: S3Options, fetchImpl: typeof fetch = fetch) {
    this.id = id;
    this.opts = opts;
    this.fetchImpl = fetchImpl;
    this.safeOpts = { allowHttp: opts.allowHttp === true, lookup: opts.lookup };
    assertSafeUrlSync(opts.endpoint, this.safeOpts);
    this.client = new AwsClient({
      accessKeyId: opts.accessKeyId,
      secretAccessKey: opts.secretAccessKey,
      service: "s3",
      region: opts.region || "auto",
    });
  }

  private objectUrl(key: string) {
    const endpoint = this.opts.endpoint.replace(/\/+$/, "");
    const host = new URL(endpoint);
    if (this.opts.forcePathStyle === false) {
      return `${host.protocol}//${this.opts.bucket}.${host.host}/${encodeKey(key)}`;
    }
    return `${endpoint}/${this.opts.bucket}/${encodeKey(key)}`;
  }

  private fullKey(path: string) {
    return joinKey(this.opts.rootPrefix || "", path);
  }

  private async signed(method: string, url: string, init: RequestInit = {}) {
    const signed = await this.client.sign(new Request(url, { method, ...init }));
    return safeFetch(this.fetchImpl, signed, {}, this.safeOpts);
  }

  async head(path: string): Promise<ObjectMeta | null> {
    const key = this.fullKey(path);
    const res = await this.signed("HEAD", this.objectUrl(key));
    if (res.status === 404) return null;
    if (!res.ok) throw createError({ status: res.status, message: await res.text() });
    const size = Number(res.headers.get("content-length") || 0);
    const updated = Date.parse(res.headers.get("last-modified") || "") || Date.now();
    return {
      path,
      size,
      contentType: res.headers.get("content-type") || undefined,
      etag: res.headers.get("etag") || undefined,
      updatedAt: updated,
    };
  }

  async get(path: string, opts?: { range?: { start: number; end?: number } }) {
    const key = this.fullKey(path);
    const headers: Record<string, string> = {};
    if (opts?.range) {
      const end = opts.range.end ?? "";
      headers.Range = `bytes=${opts.range.start}-${end}`;
    }
    const res = await this.signed("GET", this.objectUrl(key), { headers });
    if (res.status === 404) return null;
    if (!res.ok || !res.body) throw createError({ status: res.status, message: await res.text() });
    const meta = (await this.head(path)) || {
      path,
      size: Number(res.headers.get("content-length") || 0),
      contentType: res.headers.get("content-type") || undefined,
      etag: res.headers.get("etag") || undefined,
      updatedAt: Date.now(),
    };
    return { body: res.body as ReadableStream, meta };
  }

  async put(
    path: string,
    body: ReadableStream | ArrayBuffer | Uint8Array,
    opts: { contentType?: string; size?: number }
  ) {
    const key = this.fullKey(path);
    const headers: Record<string, string> = {};
    if (opts.contentType) headers["Content-Type"] = opts.contentType;
    const res = await this.signed("PUT", this.objectUrl(key), {
      headers,
      body: body as BodyInit,
    });
    if (!res.ok) throw createError({ status: res.status, message: await res.text() });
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
    const key = this.fullKey(path);
    const res = await this.signed("DELETE", this.objectUrl(key));
    if (!res.ok && res.status !== 404) {
      throw createError({ status: res.status, message: await res.text() });
    }
  }

  async list(prefix: string, opts?: { cursor?: string; limit?: number }) {
    return this.listObjects(prefix, opts, false);
  }

  async listRecursive(prefix: string, opts: { cursor?: string; limit: number }) {
    return this.listObjects(prefix, opts, true);
  }

  private async listObjects(prefix: string, opts: { cursor?: string; limit?: number } | undefined, recursive: boolean) {
    const keyPrefix = this.fullKey(prefix);
    const root = this.fullKey("");
    const mountPrefix = root ? `${root}/` : "";
    const stripRoot = (key: string) => key.startsWith(mountPrefix) ? key.slice(mountPrefix.length) : "";
    const endpoint = this.opts.endpoint.replace(/\/+$/, "");
    const url = new URL(`${endpoint}/${this.opts.bucket}`);
    url.searchParams.set("list-type", "2");
    if (!recursive) url.searchParams.set("delimiter", "/");
    if (keyPrefix) url.searchParams.set("prefix", keyPrefix.endsWith("/") ? keyPrefix : `${keyPrefix}/`);
    if (opts?.cursor) url.searchParams.set("continuation-token", opts.cursor);
    if (opts?.limit) url.searchParams.set("max-keys", String(opts.limit));
    const res = await this.signed("GET", url.toString());
    if (!res.ok) throw createError({ status: res.status, message: await res.text() });
    const xml = await res.text();
    const items: ObjectMeta[] = [];
    for (const block of xmlAll(xml, "Contents")) {
      const key = xmlText(block, "Key");
      const logical = stripRoot(key);
      if (!logical) continue;
      items.push({
        path: logical,
        size: Number(xmlText(block, "Size") || 0),
        etag: xmlText(block, "ETag") || undefined,
        updatedAt: Date.parse(xmlText(block, "LastModified")) || Date.now(),
        isDir: key.endsWith("/"),
      });
    }
    for (const block of xmlAll(xml, "CommonPrefixes")) {
      const key = xmlText(block, "Prefix");
      const logical = stripRoot(key);
      if (!logical) continue;
      items.push({
        path: logical.replace(/\/+$/, ""),
        size: 0,
        updatedAt: Date.now(),
        isDir: true,
      });
    }
    const truncated = xmlText(xml, "IsTruncated") === "true";
    const cursor = truncated ? xmlText(xml, "NextContinuationToken") : undefined;
    if (truncated && (!cursor || cursor === opts?.cursor)) {
      throw createError({ status: 502, message: "Could not continue listing S3" });
    }
    return { items, cursor };
  }

  async copy(from: string, to: string) {
    const dest = this.objectUrl(this.fullKey(to));
    const source = `/${this.opts.bucket}/${this.fullKey(from)}`;
    const res = await this.signed("PUT", dest, {
      headers: { "x-amz-copy-source": encodeURI(source) },
    });
    if (!res.ok) throw createError({ status: res.status, message: await res.text() });
  }

  async move(from: string, to: string) {
    await this.copy(from, to);
    await this.delete(from);
  }

  async checksum(path: string) {
    const meta = await this.head(path);
    return meta?.etag?.replace(/^"|"$/g, "") ?? null;
  }

  async mkdir(path: string) {
    const key = this.fullKey(path).replace(/\/+$/, "") + "/";
    const res = await this.signed("PUT", this.objectUrl(key), {
      headers: { "Content-Type": "application/x-directory" },
      body: "",
    });
    if (!res.ok) throw createError({ status: res.status, message: await res.text() });
  }

  async presignGet(path: string, ttlSeconds: number) {
    const url = new URL(this.objectUrl(this.fullKey(path)));
    await assertSafeUrl(url.href, this.safeOpts);
    url.searchParams.set("X-Amz-Expires", String(ttlSeconds));
    const signed = await this.client.sign(new Request(url.toString(), { method: "GET" }), {
      aws: { signQuery: true },
    });
    return signed.url;
  }

  async initUpload(path: string, opts: { contentType?: string; size?: number }): Promise<UploadPlan> {
    if ((opts.size || 0) < 8 * 1024 * 1024) return { kind: "proxy" };
    const url = new URL(this.objectUrl(this.fullKey(path)));
    url.searchParams.set("uploads", "");
    const headers: Record<string, string> = {};
    if (opts.contentType) headers["Content-Type"] = opts.contentType;
    const res = await this.signed("POST", url.toString(), { headers });
    if (!res.ok) throw createError({ status: res.status, message: await res.text() });
    const xml = await res.text();
    return {
      kind: "presigned-multipart",
      uploadId: xmlText(xml, "UploadId"),
      partSize: 8 * 1024 * 1024,
    };
  }

  async test() {
    const probe = `__folder_probe_${Date.now()}`;
    try {
      await this.put(probe, new Uint8Array(), { contentType: "application/octet-stream", size: 0 });
      await this.delete(probe);
      await this.list("");
      return { ok: true };
    } catch (err) {
      return { ok: false, message: driverErrorHint(err) };
    }
  }
}
