import type { BackgroundTask } from "../utils/background";
import { readAutocleanSettings, saveAutocleanSettings } from "../autoclean/run";
import { sendTestWebhook } from "../notifications/notify";
import { editWebhooks, readWebhooks, saveWebhook, webhookView, type Webhook } from "../notifications/store";
import { storageRepository } from "../repositories/storage";
import { userRepository } from "../repositories/user";
import { testStoredStorage } from "../services/storage-settings";
import { createSyncJob, runManualSync, updateSyncJob } from "../services/sync-jobs";
import type { StorageRecord, SyncJob, SyncRun } from "../storage/types";
import { getBlobBinding, requireSyncStore } from "../sync/runtime";
import { getSyncJob, listSyncJobs } from "../sync/service";
import { removeTransferRecord } from "../sync/transfer-records";
import { davSettings, generateDavCredential, parseDavNote } from "../utils/dav-credentials";
import { getBucketSize } from "../utils/db";
import { withFileMutationLock } from "../utils/file-mutation-lock";
import { fileIndexStatus, reconcileFileIndex, requireIndexBucket, type IndexMode } from "../utils/index-maintenance";
import { listRetentionRules } from "../utils/retention";
import { refreshStorageQuota } from "../utils/storage-quota";
import { saveStorageFromBody, toPublicStorage } from "../utils/storages";
import { readSyncDefaults, saveSyncDefaults } from "../utils/sync-defaults-store";
import { fileTools } from "./files";
import { InputError, ToolError, page, type ToolContext, type ToolHandlers } from "./result";

async function getStorage(id: string) {
  const row = await storageRepository.get(id);
  if (!row) throw new ToolError("Storage not found");
  return row;
}

function safeStorage({ config: _, lastError: _error, hasSecret: _secret, ...storage }: ReturnType<typeof toPublicStorage>) {
  return storage;
}

async function storageSummary(context: ToolContext, storage: StorageRecord, schedule?: BackgroundTask) {
  if (storage.id === "primary") {
    const totalBytes = Number(useRuntimeConfig().public.storageLimitGb) * 1_000_000_000;
    const usedBytes = await getBucketSize(context.bucket.name, schedule);
    return safeStorage(toPublicStorage({ ...storage, usedBytes, totalBytes }));
  }
  return safeStorage(toPublicStorage(storage, schedule ? refreshStorageQuota(storage, schedule) : await refreshStorageQuota(storage)));
}

async function setStorageEnabled(id: string, enabled: boolean) {
  if (id === "primary") throw new ToolError("System storage is built-in");
  const storage = await getStorage(id);
  if ((storage.enabled !== false) === enabled) return safeStorage(toPublicStorage(storage));
  return safeStorage(toPublicStorage(await saveStorageFromBody({ enabled }, storage)));
}

function jobSummary({ failedPaths, pausedReason, ...job }: SyncJob) {
  return { ...job, paused: Boolean(pausedReason), failedPathCount: failedPaths?.length ?? 0 };
}

async function getJob(id: string) {
  const job = await getSyncJob(id);
  if (!job) throw new ToolError("Job not found");
  return job;
}

function runSummary(run: SyncRun) {
  const { id, jobId, trigger, mode, status, phase, startedAt, finishedAt, stats } = run;
  return { id, jobId, trigger, mode, status, phase, startedAt, finishedAt, stats, errorCount: run.errors.length };
}

async function changeDavPassword(userId: string, id: string, enabled: boolean | null) {
  const updated = await userRepository.changeDavCredentials(userId, credentials => {
    const current = credentials.find(row => row.id === id);
    if (!current) throw new ToolError("WebDAV password not found");
    if (enabled === null) return credentials.filter(row => row !== current);
    if (enabled === current.enabled) return credentials;
    return credentials.map(row => row === current ? { ...row, enabled } : row);
  });
  if (!updated) throw new ToolError("Owner account not found");
  return enabled === null ? { id, deleted: true } : { id, enabled };
}

function indexStatus() {
  return fileIndexStatus(requireIndexBucket(getBlobBinding()));
}

function maintainIndex({ bucket }: ToolContext, mode: IndexMode) {
  const binding = requireIndexBucket(getBlobBinding());
  return withFileMutationLock(bucket.name, () => reconcileFileIndex(binding, bucket, mode));
}

async function webhookSummary(hook: Webhook) {
  const { id, name, enabled, events, autoDisabled, lastDelivery } = await webhookView(hook);
  return { id, name, enabled, events, payloadFormat: hook.payloadFormat ?? "event", autoDisabled, lastDelivery };
}

export const operations: ToolHandlers = {
  ...fileTools,
  async storage_list(context, args) {
    const result = page(await storageRepository.list(), args);
    return { ...result, items: await Promise.all(result.items.map(row => storageSummary(context, row, context.schedule))) };
  },
  async storage_get(context, { id }) {
    return storageSummary(context, await getStorage(id));
  },
  async storage_test(_, { id }) {
    const result = await testStoredStorage(id);
    if (!result.ok) throw new ToolError("Storage connection test failed; check the storage configuration");
    return { ok: true, storage: safeStorage(result.storage) };
  },
  storage_enable: (_, { id }) => setStorageEnabled(id, true),
  storage_disable: (_, { id }) => setStorageEnabled(id, false),

  async sync_list(_, args) {
    const result = page(await listSyncJobs(), args);
    return { ...result, items: result.items.map(jobSummary) };
  },
  async sync_get(_, { id }) {
    return jobSummary(await getJob(id));
  },
  async sync_create(_, args) {
    return jobSummary(await createSyncJob(args));
  },
  async sync_update(_, { id, ...patch }) {
    return jobSummary(await updateSyncJob(id, patch));
  },
  async sync_run(_, { id, retry }) {
    const result = await runManualSync(id, { retry });
    return {
      skipped: result.skipped,
      reason: "reason" in result ? result.reason : undefined,
      run: "run" in result && result.run ? runSummary(result.run) : undefined,
      job: "job" in result && result.job ? jobSummary(result.job) : undefined,
    };
  },
  async sync_history(_, { id, limit = 30 }) {
    await getJob(id);
    return { items: (await requireSyncStore().listRuns(id, limit)).map(runSummary) };
  },
  sync_record_delete: (_, { id }) => removeTransferRecord(id),

  async webdav_status({ user, origin }) {
    const settings = await davSettings(user);
    return {
      url: new URL("/dav", origin).href,
      username: settings.username,
      enabled: settings.credentials.some(row => row.enabled),
    };
  },
  async webdav_password_list({ user }, args) {
    const result = page(user.davCredentials ?? [], args);
    const settings = await davSettings({ ...user, davCredentials: result.items });
    return {
      ...result,
      items: settings.credentials.map(({ id, note, enabled, createdAt, lastUsedAt }) =>
        ({ id, note, enabled, createdAt, lastUsedAt })),
    };
  },
  async webdav_password_add({ user }, { note: rawNote, password: custom }) {
    const note = parseDavNote(rawNote);
    if (!note || (custom !== undefined && /[\u0000-\u001f\u007f]/.test(custom))) {
      throw new InputError("Supply a label and, optionally, a nonempty password without control characters");
    }
    const { credential, password } = await generateDavCredential(note, custom);
    const updated = await userRepository.changeDavCredentials(user.id, rows => [...rows, credential]);
    if (!updated) throw new ToolError("Owner account not found");
    return { id: credential.id, note, enabled: true, password };
  },
  webdav_password_enable: ({ user }, { id }) => changeDavPassword(user.id, id, true),
  webdav_password_disable: ({ user }, { id }) => changeDavPassword(user.id, id, false),
  webdav_password_delete: ({ user }, { id }) => changeDavPassword(user.id, id, null),

  async settings_get({ user, bucket }) {
    const [syncDefaults, autoclean, retention, index] = await Promise.all([
      readSyncDefaults(), readAutocleanSettings(), listRetentionRules(bucket), indexStatus(),
    ]);
    return { general: { locale: user.locale ?? null }, syncDefaults, autoclean, retention, index };
  },
  async settings_update({ user }, { locale, syncDefaults, autoclean }) {
    if (locale !== undefined) {
      const updated = await userRepository.setLocale(user.id, locale);
      if (!updated) throw new ToolError("Owner account not found");
      return { locale: updated.locale };
    }
    if (syncDefaults) {
      const next = await saveSyncDefaults({ ...await readSyncDefaults(), ...syncDefaults });
      if (!next) throw new InputError("Invalid sync defaults");
      return { syncDefaults: next };
    }
    const next = await saveAutocleanSettings({ ...await readAutocleanSettings(), ...autoclean });
    if (!next) throw new InputError("Invalid automatic cleanup settings");
    return { autoclean: next };
  },
  index_status: indexStatus,
  index_update: context => maintainIndex(context, "update"),
  index_rebuild: context => maintainIndex(context, "rebuild"),

  async webhook_list(_, args) {
    const result = page((await readWebhooks()).webhooks, args);
    return { ...result, items: await Promise.all(result.items.map(webhookSummary)) };
  },
  async webhook_add(_, args) {
    let created: Webhook | undefined;
    await editWebhooks(async hooks => {
      const next = await saveWebhook(hooks, undefined, args);
      created = next[next.length - 1];
      return next;
    });
    if (!created) throw new ToolError("Webhook not found");
    return webhookSummary(created);
  },
  webhook_test: (_, { id }) => sendTestWebhook(id),
};
