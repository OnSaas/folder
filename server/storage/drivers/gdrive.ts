import type { DriverCaps, ObjectMeta, QuotaInfo, StorageDriver, UploadPlan } from "./types";
import { driverError, formBody, joinKey, SIMPLE_UPLOAD_LIMIT, toBytes, uploadBackoff, uploadChunks, uploadSize, type UploadBody } from "./http";
import { safeFetch, UnsafeUrlError } from "../../utils/ssrf";
import { driverErrorHint } from "./errors";
import type { OAuthOptions } from "./onedrive";

export type GDriveOptions = OAuthOptions & {
  rootFolderId?: string;
};

const FOLDER = "application/vnd.google-apps.folder";

const caps: DriverCaps = {
  list: true,
  range: true,
  move: true,
  copy: true,
  mkdir: true,
  presignGet: false,
  presignPut: false,
  multipart: false,
  checksum: true,
  quota: true,
  deltaList: false,
  resumeUpload: false,
};

type DriveFile = {
  id?: string;
  name?: string;
  mimeType?: string;
  size?: string;
  modifiedTime?: string;
  md5Checksum?: string;
};

function fileMeta(file: DriveFile, path: string): ObjectMeta {
  return {
    path,
    size: Number(file.size || 0),
    contentType: file.mimeType,
    etag: file.md5Checksum,
    updatedAt: Date.parse(file.modifiedTime || "") || Date.now(),
    isDir: file.mimeType === FOLDER,
  };
}

async function readDriveJson<T>(response: Response): Promise<T> {
  try {
    return await response.json() as T;
  } catch {
    driverError(502, "Invalid Google Drive response");
  }
}

export class GDriveDriver implements StorageDriver {
  readonly id: string;
  readonly type = "gdrive" as const;
  readonly caps = caps;
  private opts: GDriveOptions;
  private fetchImpl: typeof fetch;
  private accessToken = "";
  private expiresAt = 0;
  private refreshInFlight?: Promise<string>;
  private idCache = new Map<string, string>();

  constructor(id: string, opts: GDriveOptions, fetchImpl: typeof fetch = fetch) {
    this.id = id;
    this.opts = opts;
    this.fetchImpl = fetchImpl;
  }

  private rootId() {
    return this.opts.rootFolderId || "root";
  }

  private async token() {
    if (this.refreshInFlight) return this.refreshInFlight;
    if (this.accessToken && this.expiresAt > Date.now() + 30_000) return this.accessToken;
    this.refreshInFlight = this.refreshAccessToken().finally(() => {
      this.refreshInFlight = undefined;
    });
    return this.refreshInFlight;
  }

  private async refreshAccessToken() {
    const oldToken = this.opts.refreshToken;
    let url = "https://oauth2.googleapis.com/token";
    let init: RequestInit;
    if (this.opts.useOnlineApi) {
      const query = formBody({ refresh_ui: oldToken, server_use: "true", driver_txt: "googleui_go" });
      url = `https://api.oplist.org/googleui/renewapi?${query}`;
      init = { method: "GET" };
    } else {
      init = {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: formBody({
          client_id: this.opts.clientId,
          client_secret: this.opts.clientSecret,
          refresh_token: oldToken,
          grant_type: "refresh_token",
        }),
      };
    }

    let res: Response;
    try {
      res = await safeFetch(this.fetchImpl, url, init, { maxRedirects: 0 });
    } catch {
      driverError(502, "Google Drive token refresh request failed");
    }

    const json = await res.json().catch(() => null);
    const newToken = typeof json?.refresh_token === "string" ? json.refresh_token : "";
    if (!res.ok || json?.error || typeof json?.access_token !== "string" || !json.access_token ||
        (this.opts.useOnlineApi && !newToken)) {
      const status = res.ok ? 401 : res.status;
      driverError(status, `Google Drive token refresh failed (${status})`);
    }

    const ttl = Number(json.expires_in);
    this.accessToken = json.access_token;
    this.expiresAt = Date.now() + (Number.isFinite(ttl) && ttl > 0 ? ttl : 3600) * 1000;
    if (this.opts.useOnlineApi && newToken !== oldToken) {
      this.opts.refreshToken = newToken;
      try {
        await this.opts.onRefreshTokenRotated?.(oldToken, newToken);
      } catch {
        // Keep using the rotated token if persistence fails.
      }
    }
    return this.accessToken;
  }

  private async api(method: string, url: string, init: RequestInit = {}, crossOrigin: "deny" | "strip" = "deny") {
    const request = async (token: string) => {
      try {
        return await safeFetch(this.fetchImpl, url, {
          method,
          ...init,
          headers: { authorization: `Bearer ${token}`, ...(init.headers || {}) },
        }, { crossOrigin });
      } catch (error) {
        if (error instanceof UnsafeUrlError) throw error;
        driverError(502, "Google Drive request failed");
      }
    };

    const token = await this.token();
    const res = await request(token);
    if (res.status !== 401) return res;
    if (this.accessToken === token) this.expiresAt = 0;
    if (init.body instanceof ReadableStream) return res;

    void res.body?.cancel().catch(() => {});
    const retryToken = await this.token();
    const retry = await request(retryToken);
    if (retry.status === 401 && this.accessToken === retryToken) this.expiresAt = 0;
    return retry;
  }

  async testWithRefreshToken() {
    const before = this.opts.refreshToken;
    const result = await this.test();
    return {
      ...result,
      refreshToken: this.opts.refreshToken === before ? undefined : this.opts.refreshToken,
    };
  }

  private async findChild(parentId: string, name: string, folder?: boolean) {
    const q = [
      `name = '${name.replace(/'/g, "\\'")}'`,
      `'${parentId}' in parents`,
      "trashed = false",
      folder === true ? `mimeType = '${FOLDER}'` : folder === false ? `mimeType != '${FOLDER}'` : "",
    ]
      .filter(Boolean)
      .join(" and ");
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,size,modifiedTime,md5Checksum)&pageSize=1`;
    const res = await this.api("GET", url);
    if (!res.ok) driverError(res.status, "Google Drive request failed");
    const json = await readDriveJson<{ files?: DriveFile[] }>(res);
    return json.files?.[0] || null;
  }

  private async resolve(path: string, createFolders = false, fresh = false): Promise<{ parentId: string; file: DriveFile | null; name: string }> {
    const key = joinKey(this.opts.rootPrefix || "", path);
    const parts = key.split("/").filter(Boolean);
    let parentId = this.rootId();
    if (!parts.length) return { parentId, file: { id: parentId, name: "", mimeType: FOLDER }, name: "" };
    for (let i = 0; i < parts.length - 1; i++) {
      const cached = this.idCache.get(parts.slice(0, i + 1).join("/"));
      if (cached && !fresh) {
        parentId = cached;
        continue;
      }
      let folder = await this.findChild(parentId, parts[i], true);
      if (!folder && createFolders) {
        folder = await this.createFolder(parentId, parts[i]);
      }
      if (!folder?.id) driverError(404, `Folder not found: ${parts[i]}`);
      parentId = folder.id;
      this.idCache.set(parts.slice(0, i + 1).join("/"), parentId);
    }
    const name = parts[parts.length - 1];
    const file = await this.findChild(parentId, name);
    return { parentId, file, name };
  }

  private async createFolder(parentId: string, name: string) {
    const res = await this.api("POST", "https://www.googleapis.com/drive/v3/files", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER, parents: [parentId] }),
    });
    if (!res.ok) driverError(res.status, "Google Drive request failed");
    return await readDriveJson<DriveFile>(res);
  }

  async head(path: string) {
    const { file } = await this.resolve(path);
    if (!file) return null;
    return fileMeta(file, path);
  }

  async get(path: string, opts?: { range?: { start: number; end?: number } }) {
    const { file } = await this.resolve(path);
    if (!file?.id) return null;
    if (file.mimeType === FOLDER) return null;
    const headers: Record<string, string> = {};
    if (opts?.range) {
      const end = opts.range.end ?? "";
      headers.Range = `bytes=${opts.range.start}-${end}`;
    }
    const res = await this.api("GET", `https://www.googleapis.com/drive/v3/files/${file.id}?alt=media`, { headers }, "strip");
    if (res.status === 404) return null;
    if (!res.ok || !res.body) driverError(res.status, "Google Drive request failed");
    return { body: res.body, meta: fileMeta(file, path) };
  }

  async put(path: string, body: ReadableStream | ArrayBuffer | Uint8Array, opts: { contentType?: string; size?: number }) {
    const size = uploadSize(body, opts.size);
    if (size !== undefined && size > SIMPLE_UPLOAD_LIMIT) return this.putSession(path, body, size, opts.contentType);
    const bytes = await toBytes(body, size);
    if (bytes.byteLength > SIMPLE_UPLOAD_LIMIT) return this.putSession(path, bytes, bytes.byteLength, opts.contentType);
    const { parentId, file, name } = await this.resolve(path, true);
    let id = file?.id;
    if (!id) {
      const created = await this.api("POST", "https://www.googleapis.com/drive/v3/files", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, parents: [parentId] }),
      });
      if (!created.ok) driverError(created.status, "Google Drive request failed");
      id = (await readDriveJson<DriveFile>(created)).id;
    }
    const res = await this.api(
      "PATCH",
      `https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`,
      {
        headers: { "content-type": opts.contentType || "application/octet-stream" },
        body: bytes as BodyInit,
      }
    );
    if (!res.ok) driverError(res.status, "Google Drive request failed");
    const updated = await readDriveJson<DriveFile>(res);
    return fileMeta({ ...updated, size: String(bytes.byteLength), mimeType: opts.contentType }, path);
  }

  private async putSession(path: string, body: UploadBody, size: number, contentType?: string) {
    try {
      const { parentId, file, name } = await this.resolve(path, true);
      const endpoint = "https://www.googleapis.com/upload/drive/v3/files";
      const url = file?.id ? `${endpoint}/${file.id}` : endpoint;
      const mediaType = contentType || "application/octet-stream";
      const session = await this.api(file?.id ? "PATCH" : "POST", `${url}?uploadType=resumable`, {
        headers: {
          "content-type": "application/json",
          "x-upload-content-type": mediaType,
          "x-upload-content-length": String(size),
        },
        body: JSON.stringify(file?.id ? {} : { name, parents: [parentId] }),
      });
      const location = session.headers.get("location");
      void session.body?.cancel().catch(() => {});
      if (!session.ok) driverError(session.status, "Google Drive request failed");
      if (!location?.startsWith("https://www.googleapis.com/")) {
        driverError(502, "Google Drive returned an invalid upload session URL");
      }
      // Drive requires non-final chunks to be multiples of 256 KiB.
      for await (const { offset, chunk } of uploadChunks(body, size, 4 * 1024 * 1024)) {
        const end = offset + chunk.byteLength;
        let next = offset;
        for (let attempt = 0; attempt < 3; attempt++) {
          const payload = chunk.subarray(next - offset);
          let response = await safeFetch(this.fetchImpl, location, {
            method: "PUT",
            headers: {
              "content-type": mediaType,
              "content-length": String(payload.byteLength),
              "content-range": `bytes ${next}-${end - 1}/${size}`,
            },
            body: payload as BodyInit,
          }).catch(() => undefined);
          if (!response || response.status >= 500) {
            void response?.body?.cancel().catch(() => {});
            await uploadBackoff(attempt);
            response = await safeFetch(this.fetchImpl, location, {
              method: "PUT",
              headers: { "content-length": "0", "content-range": `bytes */${size}` },
              body: "",
            }).catch(() => driverError(502, "Google Drive request failed"));
          }
          if (response.ok) {
            if (end !== size) driverError(502, "Google Drive upload session ended early");
            const updated = await readDriveJson<DriveFile>(response);
            return fileMeta({ ...updated, size: String(size), mimeType: contentType }, path);
          }
          void response.body?.cancel().catch(() => {});
          if (response.status !== 308) driverError(response.status, "Google Drive request failed");
          const range = response.headers.get("range");
          next = range ? Number(/^bytes=0-([0-9]+)$/i.exec(range)?.[1]) + 1 : 0;
          if (next === end && end < size) break;
          if (attempt === 2 || !(next >= offset && next < end)) {
            driverError(502, "Google Drive upload session did not advance");
          }
          await uploadBackoff(attempt);
        }
      }
      driverError(502, "Google Drive upload session did not finish");
    } finally {
      // Drive v3 documents expiry for abandoned resumable sessions.
      if (body instanceof ReadableStream && !body.locked) void body.cancel().catch(() => {});
    }
  }

  async delete(path: string) {
    const { file } = await this.resolve(path);
    if (!file?.id) return;
    const res = await this.api("DELETE", `https://www.googleapis.com/drive/v3/files/${file.id}`);
    if (res.status !== 404 && !res.ok) driverError(res.status, "Google Drive request failed");
  }

  async list(prefix: string) {
    const { file } = await this.resolve(prefix);
    const folderId = file?.id;
    if (!folderId) return { items: [] as ObjectMeta[] };
    const { items } = await this.listFolderPage(prefix, folderId);
    return { items };
  }

  async listDirectory(prefix: string, opts: { cursor?: string; limit: number }) {
    const { file } = await this.resolve(prefix, false, true);
    if (!file?.id || file.mimeType !== FOLDER) driverError(404, "Folder not found");
    return this.listFolderPage(prefix, file.id, opts);
  }

  private async listFolderPage(prefix: string, folderId: string, opts?: { cursor?: string; limit: number }) {
    const q = `'${folderId}' in parents and trashed = false`;
    const url = new URL("https://www.googleapis.com/drive/v3/files");
    url.searchParams.set("q", q);
    url.searchParams.set("fields", "nextPageToken,files(id,name,mimeType,size,modifiedTime,md5Checksum)");
    url.searchParams.set("pageSize", String(opts?.limit ?? 200));
    if (opts?.cursor) url.searchParams.set("pageToken", opts.cursor);
    const res = await this.api("GET", url.toString());
    if (!res.ok) driverError(res.status, "Google Drive request failed");
    const json = await readDriveJson<{ files?: DriveFile[]; nextPageToken?: string }>(res);
    const items = (json.files || [])
      .filter((item) => item.mimeType === FOLDER || !String(item.mimeType || "").startsWith("application/vnd.google-apps"))
      .map((item) => fileMeta(item, joinKey(prefix, item.name || "")));
    return { items, cursor: json.nextPageToken };
  }

  async move(from: string, to: string) {
    const src = await this.resolve(from);
    if (!src.file?.id) driverError(404, "Source not found");
    const dest = await this.resolve(to, true);
    const name = dest.name;
    const res = await this.api(
      "PATCH",
      `https://www.googleapis.com/drive/v3/files/${src.file.id}?addParents=${dest.parentId}&removeParents=${src.parentId}`,
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      }
    );
    if (!res.ok) driverError(res.status, "Google Drive request failed");
  }

  async copy(from: string, to: string) {
    const got = await this.get(from);
    if (!got) driverError(404, "Source not found");
    await this.put(to, got.body, { contentType: got.meta.contentType, size: got.meta.size || undefined });
  }

  async mkdir(path: string) {
    const { parentId, file, name } = await this.resolve(path, true);
    if (file) return;
    await this.createFolder(parentId, name);
  }

  async initUpload(): Promise<UploadPlan> {
    return { kind: "proxy" };
  }

  async checksum(path: string) {
    const meta = await this.head(path);
    return meta?.etag ?? null;
  }

  async quota(): Promise<QuotaInfo | null> {
    const res = await this.api("GET", "https://www.googleapis.com/drive/v3/about?fields=storageQuota");
    if (!res.ok) return null;
    const json = await readDriveJson<{ storageQuota?: { usage?: string; limit?: string } }>(res);
    const { usage, limit } = json.storageQuota ?? {};
    if (typeof usage !== "string" || !usage.trim()) return null;
    const used = Number(usage);
    if (!Number.isFinite(used) || used < 0) return null;
    const total = typeof limit === "string" ? Number(limit) : NaN;
    return { usedBytes: used, totalBytes: Number.isFinite(total) && total > 0 ? total : undefined };
  }

  async test() {
    const probe = `.folder-probe-${this.id}`;
    try {
      await this.put(probe, new Uint8Array([1]), { contentType: "application/octet-stream", size: 1 });
      await this.delete(probe);
      return { ok: true };
    } catch (err) {
      const status = (err as { statusCode?: number } | null)?.statusCode;
      if (status === 401) return { ok: false, message: "credentials" };
      if (status === 403) return { ok: false, message: "permission" };
      return { ok: false, message: driverErrorHint(err) };
    }
  }
}
