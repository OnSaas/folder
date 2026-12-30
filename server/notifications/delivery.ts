import { DEFAULT_WEBHOOK_TEMPLATES, type DeliveryStatus, type WebhookEvent, type WebhookPayloadFormat, type WebhookPayloadSettings, type WEBHOOK_TEMPLATE_FIELDS } from "../../shared/webhooks";
import type { SyncRun } from "../storage/types";
import { assertSafeUrl, type SafeUrlOptions, UnsafeUrlError } from "../utils/ssrf";

export type Notification = {
  id: string;
  event: WebhookEvent | "webhook.test";
  time: string;
  task: { id: string; name: string; runId: string };
  status: string;
  stats: Pick<SyncRun["stats"], "copied" | "failed" | "skipped" | "bytes" | "scanned" | "deleted">;
};

export const DELIVERY_TIMEOUT_MS = 10_000;
export const RETRY_DELAYS_MS = [1_000, 2_000] as const;
export const FAILURE_THRESHOLD = 5;

export function notificationForRun(run: SyncRun, name: string, authFailure = false): Notification | null {
  const outcome = run.status === "success" ? "completed"
    : run.status === "cancelled" ? "cancelled"
    : authFailure || ["failed", "partial", "blocked"].includes(run.status) ? "failed" : null;
  if (!outcome || run.finishedAt === undefined) return null;
  const kind = run.trigger === "immediate" ? "transfer" : "sync";
  const { copied, failed, skipped, bytes, scanned, deleted } = run.stats;
  return {
    id: `${kind}:${run.id}`,
    event: `${kind}.${outcome}`,
    time: new Date(run.finishedAt).toISOString(),
    task: { id: run.jobId, name, runId: run.id },
    status: run.status,
    stats: { copied, failed, skipped, bytes, scanned, deleted },
  };
}

export function testNotification(format: WebhookPayloadFormat = "event"): Notification {
  const id = crypto.randomUUID();
  return {
    id: `test:${id}`, event: "webhook.test", time: new Date().toISOString(),
    task: { id, name: "Folder webhook test", runId: id }, status: "test",
    stats: format === "title-body"
      ? { copied: 3, failed: 1, skipped: 2, bytes: 2_500_000, scanned: 6, deleted: 0 }
      : { copied: 0, failed: 0, skipped: 0, bytes: 0, scanned: 0, deleted: 0 },
  };
}

function formatSize(bytes: number) {
  if (bytes < 1_000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Number((bytes / 1_000).toFixed(2))} KB`;
  return `${Number((bytes / 1_000_000).toFixed(2))} MB`;
}

export function buildBody(notification: Notification, siteId: string, settings?: Partial<WebhookPayloadSettings>) {
  if (settings?.payloadFormat !== "title-body") return JSON.stringify({ ...notification, siteId });

  const { task, event, status, time, stats: { copied, failed, skipped, bytes } } = notification;
  const values: Record<typeof WEBHOOK_TEMPLATE_FIELDS[number], string | number> = {
    taskName: task.name, event, status, time, copied, failed, skipped, bytes: formatSize(bytes),
  };
  const render = (template: string) => template.replace(/\{\{\s*(\w+)\s*\}\}/g, (token, key: keyof typeof values) =>
    Object.hasOwn(values, key) ? String(values[key]) : token,
  );
  return JSON.stringify({
    title: render(settings.titleTemplate?.trim() ? settings.titleTemplate : DEFAULT_WEBHOOK_TEMPLATES.titleTemplate),
    body: render(settings.bodyTemplate?.trim() ? settings.bodyTemplate : DEFAULT_WEBHOOK_TEMPLATES.bodyTemplate),
  });
}

export async function validateWebhookUrl(raw: string, lookup?: SafeUrlOptions["lookup"]) {
  const url = await assertSafeUrl(raw, { publicOnly: true, lookup });
  if (url.hash) throw new UnsafeUrlError("Invalid webhook URL");
  return url;
}

// X-Folder-Signature is sha256=<lowercase hex HMAC-SHA-256 of the raw UTF-8 body>.
export async function signBody(body: string, secret: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return "sha256=" + Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, "0")).join("");
}

export type DeliveryOptions = {
  test?: boolean;
  fetcher?: typeof fetch;
  lookup?: SafeUrlOptions["lookup"];
  sleep?: (ms: number) => Promise<void>;
};

export async function deliver(
  target: { url: string; secret: string } & Partial<WebhookPayloadSettings>, notification: Notification, siteId: string,
  { test = false, fetcher = fetch, lookup, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }: DeliveryOptions = {},
): Promise<DeliveryStatus> {
  const body = buildBody(notification, siteId, target);
  const headers = new Headers({ "Content-Type": "application/json", "X-Folder-Delivery": notification.id });
  if (target.secret) headers.set("X-Folder-Signature", await signBody(body, target.secret));

  let httpStatus: number | null = null;
  for (let attempt = 0; attempt <= (test ? 0 : RETRY_DELAYS_MS.length); attempt++) {
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(signal.reason);
      }, DELIVERY_TIMEOUT_MS);
    });
    try {
      const request = async () => {
        const url = await validateWebhookUrl(target.url, lookup);
        signal.throwIfAborted();
        return fetcher(url, { method: "POST", headers, body, signal, redirect: "manual" });
      };
      const response = await Promise.race([request(), timeout]);
      httpStatus = response.status;
      void response.body?.cancel().catch(() => {});
      if (response.ok) return { ok: true, httpStatus, time: new Date().toISOString() };
      // Permanent HTTP errors (including redirects) will not recover on retry.
      if (httpStatus < 500 && ![408, 429].includes(httpStatus)) break;
    } catch (error) {
      httpStatus = null;
      if (error instanceof UnsafeUrlError) break;
    } finally {
      clearTimeout(timer);
    }
    const delay = RETRY_DELAYS_MS[attempt];
    if (test || delay === undefined) break;
    await sleep(delay);
  }
  return { ok: false, httpStatus, time: new Date().toISOString() };
}
