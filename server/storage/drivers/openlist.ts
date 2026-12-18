import { pathPage } from "./path-page";
import { assertSafeUrlSync, safeFetch } from "../../utils/ssrf";
import { driverError, isUnsupportedStream, joinKey, putWithLength } from "./http";
import type { DriverCaps, ObjectMeta, StorageDriver } from "./types";

type OpenListOptions = {
  endpoint: string;
  rootPrefix?: string;
  username?: string;
  password?: string;
  token?: string;
};

type OpenListItem = {
  name: string;
  size: number;
  is_dir: boolean;
  modified?: string;
  hashinfo?: string;
  raw_url?: string;
};

type OpenListTask = { id: string; state: number };

const caps: DriverCaps = {
  list: true,
  range: true,
  move: true,
  copy: true,
  mkdir: true,
  presignGet: false,
  presignPut: false,
  multipart: false,
  checksum: false,
  quota: false,
  deltaList: false,
  resumeUpload: false,
};

// Workers Free allows 50 subrequests per invocation. A scan step may do 12
// destination heads, one source head, one source list, and two logins. When
// every one of those heads falls back, two parent-list pages stay at
// 12 * (1 + 2) + (1 + 2) + 1 + 2 = 42 fetches. per_page matches list().
export const OPENLIST_HEAD_FALLBACK_PER_PAGE = 200;
export const OPENLIST_HEAD_FALLBACK_MAX_PAGES = 2;

class OpenListHeadFallbackError extends Error {
  constructor() {
    super("OpenList head fallback did not confirm the file");
  }
}

function pathParts(path: string) {
  const parts = path.split("/").filter(Boolean);
  if (parts.some((part) => part === "." || part === ".." || /[\\\0]/.test(part))) {
    driverError(400, "Invalid OpenList path");
  }
  return parts;
}

function itemMeta(path: string, item: OpenListItem): ObjectMeta {
  return {
    path,
    size: item.size,
    isDir: item.is_dir,
    updatedAt: Date.parse(item.modified || "") || 0,
    etag: item.hashinfo || undefined,
  };
}

export const OPENLIST_REACHABILITY_ERROR = "Could not reach the OpenList ";

const openListErrorMessages: Partial<Record<number, string>> = {
  401: "OpenList credentials are invalid or the token has expired",
  403: "OpenList denied this operation (403). Check the account permissions",
  404: "OpenList file or directory was not found",
  409: "An OpenList file or directory already exists at the destination",
  416: "The requested byte range is outside the OpenList file",
};

function openListError(status: number, detail = ""): never {
  const mappedMessage = typeof status === "number" ? openListErrorMessages[status] : undefined;
  const message = mappedMessage || "OpenList could not complete the request";
  driverError(mappedMessage ? status : 502, detail && detail.toLowerCase() !== message.toLowerCase()
    ? `${message}: ${detail}`
    : message);
}

export class OpenListDriver implements StorageDriver {
  readonly type = "openlist" as const;
  readonly caps = caps;
  private readonly endpoint: string;
  private readonly root: string;
  private accessToken: string;
  private loginInFlight?: Promise<string>;

  constructor(
    readonly id: string,
    private readonly options: OpenListOptions,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    const url = assertSafeUrlSync(options.endpoint);
    if (url.search || url.hash) driverError(400, "Use an OpenList instance URL without a query or fragment");
    this.endpoint = url.toString().replace(/\/+$/, "");
    this.root = pathParts(options.rootPrefix || "").join("/");
    this.accessToken = options.token || "";
  }

  private path(path: string) {
    return `/${joinKey(this.root, pathParts(path).join("/"))}`;
  }

  private async request<T>(route: string, init: RequestInit, token = "") {
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", token);
    let response: Response;
    const startedAt = Date.now();
    try {
      response = await safeFetch(this.fetchImpl, `${this.endpoint}/api/${route}`, { ...init, headers });
    } catch (error) {
      if (init.body instanceof ReadableStream && isUnsupportedStream(error)) throw error;
      this.reachabilityError(route.split("?")[0]!, startedAt, error, token, init.body);
    }
    const result = await response.json().catch(() => null) as {
      code: number;
      message?: unknown;
      data: T;
    } | null;
    let status = response.ok ? result?.code || 502 : response.status;
    // OpenList wraps some filesystem errors in a 500 envelope.
    if (status === 500 || status === 403) {
      const message = String(result?.message || "");
      if (/\b(object|file|directory|folder|storage) not found\b/i.test(message)) status = 404;
      if (/\balready exists?\b|\bfile \[[^\]]+\] exists\b/i.test(message)) status = 409;
    }
    const message = typeof result?.message === "string" ? result.message : "";
    const detail = status === 200 && route !== "auth/login" ? "" : this.errorDetail(message, token);
    return { status, data: result?.data, detail };
  }

  private reachabilityError(stage: string, startedAt: number, error: unknown, token: string, body?: RequestInit["body"]): never {
    const elapsedMs = Date.now() - startedAt;
    const clean = (value: string) => {
      if (typeof body === "string" && body) value = value.replaceAll(body, () => "[redacted]");
      return this.errorDetail(value, token);
    };
    const errorName = clean(error instanceof Error ? error.name : "Error");
    const errorMessage = clean(error instanceof Error ? error.message : String(error));
    console.error("OpenList fetch failed", {
      stage, elapsedMs, errorName, errorMessage, endpointHost: new URL(this.endpoint).host,
    });
    const target = stage === "download" ? "download" : "instance";
    driverError(502, `${OPENLIST_REACHABILITY_ERROR}${target} (${stage} after ${elapsedMs}ms): ${errorName}: ${errorMessage}`);
  }

  private errorDetail(message: string, token: string) {
    for (const credential of [token, this.accessToken, this.options.token, this.options.password]) {
      if (!credential) continue;
      for (const value of new Set([credential, JSON.stringify(credential).slice(1, -1), encodeURIComponent(credential)])) {
        message = message.replaceAll(value, () => "[redacted]");
      }
    }
    // Upstream messages and download exceptions can include signed URLs.
    return message.replace(/https?:\/\/[^\s"'<>]+/gi, "[redacted URL]").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, 300).trimEnd();
  }

  private json(data: unknown): RequestInit {
    return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) };
  }

  private token() {
    if (this.accessToken) return Promise.resolve(this.accessToken);
    if (!this.options.username || !this.options.password) openListError(401);
    this.loginInFlight ??= this.request<{ token: string }>("auth/login", this.json({
      username: this.options.username,
      password: this.options.password,
    })).then(({ status, data, detail }) => {
      if (status !== 200 || !data?.token) openListError(status === 200 || status === 400 ? 401 : status, detail);
      return this.accessToken = data.token;
    }).finally(() => { this.loginInFlight = undefined; });
    return this.loginInFlight;
  }

  private async apiResult<T>(route: string, init: RequestInit) {
    const token = await this.token();
    let result = await this.request<T>(route, init, token);
    if (result.status === 401 && this.options.username && this.options.password) {
      if (this.accessToken === token) this.accessToken = "";
      if (!(init.body instanceof ReadableStream)) result = await this.request<T>(route, init, await this.token());
    }
    return result;
  }

  private async api<T>(route: string, init: RequestInit, missingOk = false): Promise<T | undefined> {
    const result = await this.apiResult<T>(route, init);
    if (missingOk && result.status === 404) return undefined;
    if (result.status !== 200) openListError(result.status, result.detail);
    return result.data;
  }

  private stat(path: string) {
    return this.api<OpenListItem>("fs/get", this.json({ path: this.path(path) }), true);
  }

  // fs/get 5xx (after not-found / conflict remapping) is retried via the parent
  // listing. get() still uses stat(), so a server error there throws instead of
  // looking like a missing object when the listing has no raw_url.
  async head(path: string) {
    const result = await this.apiResult<OpenListItem>("fs/get", this.json({ path: this.path(path) }));
    if (result.status === 404) return null;
    if (result.status === 200) return result.data ? itemMeta(path, result.data) : null;
    if (result.status >= 500) {
      try {
        return await this.headFromParentList(path);
      } catch (error) {
        if (!(error instanceof OpenListHeadFallbackError)) throw error;
      }
    }
    openListError(result.status, result.detail);
  }

  private async headFromParentList(path: string): Promise<ObjectMeta | null> {
    const parts = pathParts(path);
    const name = parts.pop();
    if (!name) throw new OpenListHeadFallbackError();
    const parent = parts.join("/");
    let seen = 0;
    for (let page = 1; page <= OPENLIST_HEAD_FALLBACK_MAX_PAGES; page++) {
      let data: { content: OpenListItem[] | null; total: number } | undefined;
      try {
        data = await this.api("fs/list", this.json({
          path: this.path(parent),
          password: "",
          page,
          per_page: OPENLIST_HEAD_FALLBACK_PER_PAGE,
          refresh: false,
        }));
      } catch {
        throw new OpenListHeadFallbackError();
      }
      if (!data || !Number.isFinite(data.total)) throw new OpenListHeadFallbackError();
      const items = data.content || [];
      const match = items.find((item) => item.name === name);
      if (match) return itemMeta(path, match);
      seen += items.length;
      const covered = items.length === 0 || seen >= data.total
        || page * OPENLIST_HEAD_FALLBACK_PER_PAGE >= data.total;
      if (covered) return null;
    }
    // The name may still sit past the page cap. Do not report it missing.
    throw new OpenListHeadFallbackError();
  }

  async list(prefix: string, opts?: { cursor?: string; limit?: number }) {
    const page = Number(opts?.cursor ?? 1);
    const perPage = opts?.limit ?? 200;
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(perPage) || perPage < 1) {
      driverError(400, "Invalid OpenList pagination");
    }
    const data = await this.api<{ content: OpenListItem[] | null; total: number }>("fs/list", this.json({
      path: this.path(prefix), password: "", page, per_page: perPage, refresh: false,
    }));
    if (!data || !Number.isFinite(data.total)) openListError(502);
    const items = (data.content || []).map((item) => {
      if (!item.name || pathParts(item.name).length !== 1 || item.name.includes("/")) {
        driverError(502, "OpenList returned an invalid file name");
      }
      return itemMeta(joinKey(prefix, item.name), item);
    });
    return { items, cursor: page * perPage < data.total ? String(page + 1) : undefined };
  }

  async listRecursive(prefix: string, opts: { cursor?: string; limit: number }) {
    const pending: { path: string; cursor?: string; after?: string }[] = opts.cursor
      ? JSON.parse(opts.cursor)
      : [{ path: prefix }];
    const current = pending.pop();
    if (!current) return { items: [] };
    // Keep the upstream page size stable for persisted page-number cursors.
    const page = await this.list(current.path, { cursor: current.cursor });
    const { items, after } = pathPage(page.items, opts.limit, current.after);
    if (after !== undefined) {
      pending.push({ ...current, after });
    } else if (page.cursor) {
      pending.push({ path: current.path, cursor: page.cursor });
    }
    for (const item of items) {
      if (item.isDir) pending.push({ path: item.path });
    }
    return {
      items: items.filter((item) => !item.isDir),
      cursor: pending.length ? JSON.stringify(pending) : undefined,
    };
  }

  async get(path: string, opts?: { range?: { start: number; end?: number } }) {
    const item = await this.stat(path);
    if (!item || item.is_dir) return null;
    if (!item.raw_url) driverError(502, "OpenList did not provide a download URL");
    const headers = new Headers();
    if (opts?.range) headers.set("Range", `bytes=${opts.range.start}-${opts.range.end ?? ""}`);
    let response: Response;
    const startedAt = Date.now();
    try {
      const download = new URL(item.raw_url, `${this.endpoint}/`);
      response = await safeFetch(this.fetchImpl, download.toString(), { headers }, { crossOrigin: "strip" });
    } catch (error) {
      this.reachabilityError("download", startedAt, error, this.accessToken);
    }
    if (response.status === 404) return null;
    if (!response.ok || !response.body) openListError(response.status);
    if (opts?.range && response.status !== 206) {
      await response.body.cancel();
      driverError(502, "The OpenList download server did not honor the byte range");
    }
    return {
      body: response.body,
      meta: { ...itemMeta(path, item), contentType: response.headers.get("content-type") || undefined },
    };
  }

  async put(path: string, body: ReadableStream | ArrayBuffer | Uint8Array, opts: { contentType?: string; size?: number }) {
    const target = this.path(path);
    if (!pathParts(path).length) driverError(400, "Choose a file path inside the OpenList root");
    const size = await putWithLength(body, opts.size, async (payload, length, duplex) => {
      await this.api("fs/put", {
        method: "PUT",
        headers: {
          "File-Path": encodeURIComponent(target),
          "Content-Type": opts.contentType || "application/octet-stream",
          "Content-Length": String(length),
        },
        body: payload,
        ...(duplex ? { duplex } : {}),
      });
      return length;
    });
    return { path, size, contentType: opts.contentType, updatedAt: Date.now() };
  }

  async mkdir(path: string) {
    try {
      await this.api("fs/mkdir", this.json({ path: this.path(path) }));
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode !== 409 || !(await this.head(path))?.isDir) throw error;
    }
  }

  async delete(path: string) {
    const [dir, name] = this.split(path);
    await this.api("fs/remove", this.json({ dir, names: [name] }), true);
  }

  private split(path: string): [dir: string, name: string] {
    const parts = pathParts(path);
    const name = parts.pop();
    if (!name) driverError(400, "Choose a file or directory inside the OpenList root");
    return [this.path(parts.join("/")), name];
  }

  private async rename(path: string, name: string) {
    await this.api("fs/rename", this.json({ path, name }));
  }

  private async waitForTasks(operation: "move" | "copy", tasks: OpenListTask[]) {
    for (let task of tasks) {
      for (let attempt = 0; task.state !== 2; attempt++) {
        if (task.state === 4 || task.state === 7) {
          driverError(502, `OpenList could not finish the ${operation} task`);
        }
        if (attempt === 20) {
          driverError(504, `The OpenList ${operation} task is still pending. Check OpenList before retrying`);
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
        const latest = await this.api<OpenListTask>(
          `task/${operation}/info?tid=${encodeURIComponent(task.id)}`, { method: "POST" }
        );
        if (!latest) openListError(502);
        task = latest;
      }
    }
  }

  private async relocate(operation: "move" | "copy", from: string, to: string) {
    const [srcDir, name] = this.split(from);
    const [dstDir, destName] = this.split(to);
    if (srcDir === dstDir) {
      if (name === destName) return;
      if (operation === "move") return this.rename(this.path(from), destName);
      return this.copyWithinDirectory(from, to);
    }
    if (name !== destName && await this.head(to)) openListError(409);
    const data = await this.api<{ tasks?: OpenListTask[] }>(`fs/${operation}`, this.json({
      src_dir: srcDir, dst_dir: dstDir, names: [name],
    }));
    if (data?.tasks?.length) await this.waitForTasks(operation, data.tasks);
    if (name !== destName) {
      try {
        await this.rename(`/${joinKey(dstDir, name)}`, destName);
      } catch {
        driverError(502, `OpenList completed the ${operation} under the original name. Rename it in the destination directory`);
      }
    }
  }

  private async copyWithinDirectory(from: string, to: string) {
    const source = await this.head(from);
    if (!source) openListError(404);
    if (await this.head(to)) openListError(409);
    if (source.isDir) {
      await this.mkdir(to);
      let cursor: string | undefined;
      do {
        const page = await this.list(from, { cursor });
        for (const child of page.items) {
          const [, name] = this.split(child.path);
          await this.copyWithinDirectory(child.path, joinKey(to, name));
        }
        cursor = page.cursor;
      } while (cursor);
      return;
    }
    const file = await this.get(from);
    if (!file) openListError(404);
    await this.put(to, file.body, { contentType: file.meta.contentType, size: file.meta.size });
  }

  move(from: string, to: string) {
    return this.relocate("move", from, to);
  }

  copy(from: string, to: string) {
    return this.relocate("copy", from, to);
  }

  async quota() {
    return null;
  }

  async test() {
    try {
      const health = await this.request("public/settings", { method: "GET" });
      if (health.status !== 200) return { ok: false, message: "unreachable" };
      await this.list("", { limit: 1 });
      return { ok: true };
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 401) return { ok: false, message: "credentials" };
      if (status === 403) return { ok: false, message: "permission" };
      if (status === 404) return { ok: false, message: "openlistRoot" };
      return { ok: false, message: "unreachable" };
    }
  }
}
