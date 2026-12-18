import type { DriverCaps, ObjectMeta, QuotaInfo, StorageDriver, UploadPlan } from "./types";
import { driverError, formBody, joinKey, SIMPLE_UPLOAD_LIMIT, toBytes, uploadBackoff, uploadChunks, uploadSize, type UploadBody } from "./http";
import { safeFetch } from "../../utils/ssrf";
import { driverErrorHint } from "./errors";

export type OAuthOptions = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  rootPrefix?: string;
  useOnlineApi?: boolean;
  onRefreshTokenRotated?: (oldToken: string, newToken: string) => Promise<void>;
};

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

type GraphItem = {
  id?: string;
  name?: string;
  size?: number;
  lastModifiedDateTime?: string;
  eTag?: string;
  file?: { mimeType?: string };
  folder?: unknown;
};

function itemMeta(item: GraphItem, path: string): ObjectMeta {
  return {
    path,
    size: item.size || 0,
    contentType: item.file?.mimeType,
    etag: item.eTag,
    updatedAt: Date.parse(item.lastModifiedDateTime || "") || Date.now(),
    isDir: Boolean(item.folder),
  };
}

function graphOperationError(response: Response, operation: string): never {
  void response.body?.cancel().catch(() => {});
  const reason = response.status === 500 ? ": Internal server error" : "";
  driverError(response.status, `OneDrive ${operation} failed (${response.status})${reason}`);
}

export class OneDriveDriver implements StorageDriver {
  readonly id: string;
  readonly type = "onedrive" as const;
  readonly caps = caps;
  private opts: OAuthOptions;
  private fetchImpl: typeof fetch;
  private accessToken = "";
  private expiresAt = 0;
  private refreshInFlight?: Promise<string>;

  constructor(id: string, opts: OAuthOptions, fetchImpl: typeof fetch = fetch) {
    this.id = id;
    this.opts = opts;
    this.fetchImpl = fetchImpl;
  }

  private itemPath(path: string) {
    const key = joinKey(this.opts.rootPrefix || "", path);
    if (!key) return "https://graph.microsoft.com/v1.0/me/drive/root";
    return `https://graph.microsoft.com/v1.0/me/drive/root:/${key.split("/").map(encodeURIComponent).join("/")}`;
  }

  private childrenUrl(path: string) {
    const suffix = joinKey(this.opts.rootPrefix || "", path) ? ":/children" : "/children";
    return `${this.itemPath(path)}${suffix}`;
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
    let url = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
    let init: RequestInit;
    if (this.opts.useOnlineApi) {
      const query = formBody({ refresh_ui: oldToken, server_use: "true", driver_txt: "onedrive_pr" });
      url = `https://api.oplist.org/onedrive/renewapi?${query}`;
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
          scope: "offline_access files.readwrite.all",
        }),
      };
    }

    let res: Response;
    try {
      res = await safeFetch(this.fetchImpl, url, init, { maxRedirects: 0 });
    } catch {
      driverError(502, "OneDrive token refresh request failed");
    }

    const json = await res.json().catch(() => null);
    if (!res.ok || json?.error || typeof json?.access_token !== "string" || !json.access_token) {
      let detail = json?.text || json?.error_description || json?.error;
      if (typeof detail !== "string") detail = "";
      const secrets = [oldToken, this.accessToken, this.opts.clientSecret, json?.access_token, json?.refresh_token];
      for (const secret of secrets) {
        if (typeof secret !== "string" || !secret) continue;
        detail = detail.replaceAll(secret, "[redacted]");
        const encoded = formBody({ token: secret }).slice("token=".length);
        detail = detail.replaceAll(encoded, "[redacted]");
        detail = detail.replaceAll(encodeURIComponent(new URLSearchParams({ token: secret }).get("token")!), "[redacted]");
      }
      if (res.ok && this.opts.useOnlineApi && /\binternal server error\b/i.test(detail)) {
        driverError(502, "OneDrive token refresh failed (502): Internal server error");
      }
      const status = res.ok ? 401 : res.status;
      driverError(status, `OneDrive token refresh failed (${status})${detail ? `: ${detail}` : ""}`);
    }

    this.accessToken = json.access_token;
    this.expiresAt = Date.now() + (json.expires_in || 3600) * 1000;
    const newToken = json.refresh_token;
    if (typeof newToken === "string" && newToken && newToken !== oldToken) {
      this.opts.refreshToken = newToken;
      try {
        await this.opts.onRefreshTokenRotated?.(oldToken, newToken);
      } catch {
        // Keep using the rotated token if persistence fails.
      }
    }
    return this.accessToken;
  }

  private async graph(method: string, url: string, init: RequestInit = {}, crossOrigin: "deny" | "strip" = "deny") {
    const request = (token: string) => safeFetch(this.fetchImpl, url, {
      method,
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.headers || {}),
      },
    }, { crossOrigin });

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

  async head(path: string) {
    const res = await this.graph("GET", this.itemPath(path));
    if (res.status === 404) return null;
    if (!res.ok) graphOperationError(res, "metadata request");
    return itemMeta((await res.json()) as GraphItem, path);
  }

  async get(path: string, opts?: { range?: { start: number; end?: number } }) {
    const headers: Record<string, string> = {};
    if (opts?.range) {
      const end = opts.range.end ?? "";
      headers.Range = `bytes=${opts.range.start}-${end}`;
    }
    const res = await this.graph("GET", `${this.itemPath(path)}:/content`, { headers }, "strip");
    if (res.status === 404) return null;
    if (!res.ok) graphOperationError(res, "download");
    if (!res.body) driverError(502, "OneDrive download did not return a file");
    const meta = (await this.head(path)) || {
      path,
      size: Number(res.headers.get("content-length") || 0),
      updatedAt: Date.now(),
    };
    return { body: res.body, meta };
  }

  async put(path: string, body: ReadableStream | ArrayBuffer | Uint8Array, opts: { contentType?: string; size?: number }) {
    const size = uploadSize(body, opts.size);
    if (size !== undefined && size > SIMPLE_UPLOAD_LIMIT) return this.putSession(path, body, size);
    const bytes = await toBytes(body, size);
    const res = await this.graph("PUT", `${this.itemPath(path)}:/content`, {
      headers: { "content-type": opts.contentType || "application/octet-stream" },
      body: bytes as BodyInit,
    });
    if (!res.ok) graphOperationError(res, "upload");
    return itemMeta((await res.json()) as GraphItem, path);
  }

  private async putSession(path: string, body: UploadBody, size: number) {
    let uploadUrl: string | undefined;
    try {
      const session = await this.graph("POST", `${this.itemPath(path)}:/createUploadSession`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "replace" } }),
      });
      if (!session.ok) graphOperationError(session, "upload session creation");
      const { uploadUrl: location } = await session.json();
      if (typeof location !== "string" || !location.startsWith("https://")) {
        driverError(502, "OneDrive returned an invalid upload session URL");
      }
      uploadUrl = location;
      // Graph requires non-final fragments to be multiples of 320 KiB.
      for await (const { offset, chunk } of uploadChunks(body, size, 10 * 320 * 1024)) {
        const end = offset + chunk.byteLength;
        let next = offset;
        for (let attempt = 0; attempt < 3; attempt++) {
          const payload = chunk.subarray(next - offset);
          let response = await safeFetch(this.fetchImpl, uploadUrl, {
            method: "PUT",
            headers: {
              "content-length": String(payload.byteLength),
              "content-range": `bytes ${next}-${end - 1}/${size}`,
              "content-type": "application/octet-stream",
            },
            body: payload as BodyInit,
          }).catch(() => undefined);
          let probed = false;
          if (!response || response.status >= 500 || response.status === 416) {
            probed = true;
            void response?.body?.cancel().catch(() => {});
            await uploadBackoff(attempt);
            response = await safeFetch(this.fetchImpl, uploadUrl, { method: "GET" }, { maxRedirects: 0 })
              .catch(() => driverError(502, "OneDrive upload status request failed"));
            if (!response.ok) graphOperationError(response, "upload status request");
          } else if (response.status === 200 || response.status === 201) {
            if (end !== size) driverError(502, "OneDrive upload session ended early");
            return itemMeta(await response.json() as GraphItem, path);
          } else if (response.status !== 202) {
            graphOperationError(response, "upload");
          }
          const progress = await response.json();
          next = Number(/^([0-9]+)-/.exec(progress.nextExpectedRanges?.[0])?.[1]);
          if (next === end && end < size) break;
          if (attempt === 2 || !(next >= offset && next < end) || next % (320 * 1024) !== 0) {
            driverError(502, "OneDrive upload session did not advance");
          }
          if (!probed) await uploadBackoff(attempt);
        }
      }
      driverError(502, "OneDrive upload session did not finish");
    } catch (error) {
      if (body instanceof ReadableStream && !body.locked) void body.cancel().catch(() => {});
      if (uploadUrl) {
        const response = await safeFetch(this.fetchImpl, uploadUrl, { method: "DELETE" }).catch(() => undefined);
        void response?.body?.cancel().catch(() => {});
      }
      throw error;
    }
  }

  async delete(path: string) {
    const res = await this.graph("DELETE", this.itemPath(path));
    if (res.status !== 404 && !res.ok) driverError(res.status, await res.text());
  }

  async trashIfVersion(path: string, etag: string) {
    if (!path || !etag || etag === "*") return false;
    const res = await this.graph("DELETE", this.itemPath(path), { headers: { "If-Match": etag } });
    if (res.status === 404 || res.status === 412 || res.status === 409) return false;
    if (!res.ok) driverError(res.status, await res.text());
    return res.status === 204;
  }

  async list(prefix: string) {
    const { items } = await this.listFolderPage(prefix, this.childrenUrl(prefix));
    return { items };
  }

  async listDirectory(prefix: string, opts: { cursor?: string; limit: number }) {
    return this.listFolderPage(prefix, this.childrenUrl(prefix), opts);
  }

  private async listFolderPage(prefix: string, endpoint: string, opts?: { cursor?: string; limit: number }) {
    const url = new URL(endpoint);
    if (opts?.limit) url.searchParams.set("$top", String(opts.limit));
    if (opts?.cursor) url.searchParams.set("$skiptoken", opts.cursor);
    const res = await this.graph("GET", url.toString());
    if (!res.ok) driverError(res.status, await res.text());
    const json = (await res.json()) as { value?: GraphItem[]; "@odata.nextLink"?: string };
    const items = (json.value || []).map((item) =>
      itemMeta(item, joinKey(prefix, item.name || ""))
    );
    const next = opts && json["@odata.nextLink"];
    const cursor = next ? new URL(next).searchParams.get("$skiptoken") : undefined;
    if (next && !cursor) driverError(502, "Could not continue listing OneDrive");
    return { items, cursor: cursor || undefined };
  }

  async move(from: string, to: string) {
    const name = to.split("/").pop() || to;
    const parent = to.split("/").slice(0, -1).join("/");
    const parentUrl = this.itemPath(parent);
    const parentRes = await this.graph("GET", parentUrl);
    if (!parentRes.ok) driverError(parentRes.status, await parentRes.text());
    const parentItem = (await parentRes.json()) as GraphItem;
    const res = await this.graph("PATCH", this.itemPath(from), {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name,
        parentReference: { id: parentItem.id },
      }),
    });
    if (!res.ok) driverError(res.status, await res.text());
  }

  async copy(from: string, to: string) {
    const got = await this.get(from);
    if (!got) driverError(404, "Source not found");
    await this.put(to, got.body, { contentType: got.meta.contentType, size: got.meta.size || undefined });
  }

  async mkdir(path: string) {
    const name = path.split("/").pop() || path;
    const parent = path.split("/").slice(0, -1).join("/");
    const url = this.childrenUrl(parent);
    const res = await this.graph("POST", url, {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }),
    });
    if (res.status === 409) {
      void res.body?.cancel().catch(() => {});
      if ((await this.head(path))?.isDir) return;
    }
    if (!res.ok) graphOperationError(res, "folder creation");
  }

  async initUpload(): Promise<UploadPlan> {
    return { kind: "proxy" };
  }

  async checksum(path: string) {
    const meta = await this.head(path);
    return meta?.etag ?? null;
  }

  async quota(): Promise<QuotaInfo | null> {
    const res = await this.graph("GET", "https://graph.microsoft.com/v1.0/me/drive?$select=quota");
    if (!res.ok) return null;
    const json = (await res.json()) as { quota?: { used?: number; total?: number; remaining?: number } };
    const { used, total, remaining } = json.quota ?? {};
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0) return null;
    return {
      usedBytes: used,
      totalBytes: total != null && Number.isFinite(total) && total > 0 ? total : undefined,
      remainingBytes: remaining != null && Number.isFinite(remaining) && remaining >= 0 ? remaining : undefined,
    };
  }

  async test() {
    const probe = `.folder-probe-${this.id}`;
    try {
      await this.put(probe, new Uint8Array([1]), { contentType: "application/octet-stream", size: 1 });
      await this.delete(probe);
      return { ok: true };
    } catch (err) {
      return { ok: false, message: driverErrorHint(err) };
    }
  }
}
