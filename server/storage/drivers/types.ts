export type DriverType = "r2" | "s3" | "webdav" | "onedrive" | "gdrive" | "openlist";

export type ObjectMeta = {
  path: string;
  size: number;
  contentType?: string;
  etag?: string;
  version?: string;
  updatedAt: number;
  isDir?: boolean;
};

export type DriverCaps = {
  list: boolean;
  range: boolean;
  move: boolean;
  copy: boolean;
  mkdir: boolean;
  presignGet: boolean;
  presignPut: boolean;
  multipart: boolean;
  checksum: boolean;
  quota: boolean;
  deltaList: boolean;
  resumeUpload: boolean;
};

export type QuotaInfo = {
  usedBytes: number;
  remainingBytes?: number;
  totalBytes?: number;
};

export type UploadPlan =
  | { kind: "proxy" }
  | { kind: "presigned-multipart"; uploadId: string; partSize: number };

export interface StorageDriver {
  readonly id: string;
  readonly type: DriverType;
  readonly caps: DriverCaps;
  head(path: string, opts?: { legacyRead?: boolean }): Promise<ObjectMeta | null>;
  get(
    path: string,
    opts?: { range?: { start: number; end: number }; legacyRead?: boolean }
  ): Promise<{ body: ReadableStream; meta: ObjectMeta } | null>;
  put(
    path: string,
    body: ReadableStream | ArrayBuffer | Uint8Array,
    opts: { contentType?: string; size?: number }
  ): Promise<ObjectMeta>;
  delete(path: string): Promise<void>;
  trashIfVersion?(path: string, etag: string): Promise<boolean>;
  list?(
    prefix: string,
    opts?: { cursor?: string; limit?: number }
  ): Promise<{ items: ObjectMeta[]; cursor?: string }>;
  /** Complete shallow paging for drivers with historical single-page list behavior. */
  listDirectory?(
    prefix: string,
    opts: { cursor?: string; limit: number }
  ): Promise<{ items: ObjectMeta[]; cursor?: string }>;
  listRecursive?(
    prefix: string,
    opts: { cursor?: string; limit: number }
  ): Promise<{ items: ObjectMeta[]; cursor?: string }>;
  move?(from: string, to: string): Promise<void>;
  copy?(from: string, to: string): Promise<void>;
  mkdir?(path: string): Promise<void>;
  presignGet?(path: string, ttlSeconds: number): Promise<string>;
  initUpload?(
    path: string,
    opts: { contentType?: string; size?: number }
  ): Promise<UploadPlan>;
  checksum?(path: string): Promise<string | null>;
  quota?(): Promise<QuotaInfo | null>;
  deltaList?(
    prefix: string,
    since: number
  ): Promise<{ items: ObjectMeta[]; cursor?: string }>;
  test(): Promise<{ ok: boolean; message?: string; usedBytes?: number }>;
}

export function trashObjectKey(path: string, deletedAt: number) {
  const bucket = path.split("/")[0] || "files";
  return `.trash/${bucket}/${new Date(deletedAt).toISOString()}/${path}`;
}
