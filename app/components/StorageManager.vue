<script setup lang="ts">
import { storageTypeIcon } from "~/utils/storage-icon";

const { t } = useI18n();
const toast = useAppToast();
const config = useRuntimeConfig();
const quota = computed(() => Number(config.public.storageLimitGb || 0) * 1_000_000_000);
const { data: storages, error: loadError, refresh, pending } = useStorages();
const defaults = () => ({
  name: "",
  mountPath: "",
  type: "",
  showInSidebar: true,
  template: "",
  endpoint: "",
  region: "us-west-000",
  bucket: "",
  accessKeyId: "",
  secretAccessKey: "",
  forcePathStyle: true,
  username: "",
  password: "",
  token: "",
  rootPrefix: "",
  clientId: "",
  clientSecret: "",
  refreshToken: "",
  useOnlineApi: false,
  rootFolderId: "",
});
const editing = ref<Record<string, any>>(defaults());
const saving = ref(false);
const testingForm = ref(false);
const formOpen = ref(false);
const step = ref(1);
const editingId = ref("");
const rowBusy = ref("");
const deleting = ref("");
const deletingName = ref("");
const deleteOpen = ref(false);
const { data: bucket } = useFetch("/api/bucket", { lazy: true });
type Row = NonNullable<typeof storages.value>[number];
function usedBytes(item: Row) {
  const bytes = item.id === "primary" ? bucket.value?.size : item.quota?.used ?? item.usedBytes;
  return typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
}
function totalBytes(item: Row) {
  return item.id === "primary" ? quota.value : item.quota?.total ?? item.totalBytes;
}
function usage(item: Row) {
  const used = usedBytes(item);
  if (used == null) return "—";
  const total = totalBytes(item);
  return total != null && Number.isFinite(total) && total > 0
    ? t("usage.usedOf", { used: formatBytes(used), limit: formatBytes(total) })
    : formatBytes(used);
}
function ratio(item: Row) {
  return usageRatio(usedBytes(item), totalBytes(item));
}
function openForm(item?: Row) {
  editingId.value = item?.id || "";
  editing.value = item
    ? {
        ...defaults(),
        ...item.config,
        type: item.type,
        name: item.name,
        mountPath: item.mountPath,
        showInSidebar: item.showInSidebar !== false,
      }
    : defaults();
  step.value = item ? 2 : 1;
  formTouched.value = false;
  formSubmitted.value = false;
  formOpen.value = true;
}

const reportError = (error: unknown) => toast.add({
  title: actionErrorMessage(error, t("errors.generic"), t("errors.serverBusy")), color: "error",
});

const templates: Record<string, { endpoint: string; region: string }> = {
  aws: { endpoint: "https://s3.amazonaws.com", region: "us-east-1" },
  b2: { endpoint: "https://s3.us-west-000.backblazeb2.com", region: "us-west-000" },
  r2: { endpoint: "https://<accountid>.r2.cloudflarestorage.com", region: "auto" },
  wasabi: { endpoint: "https://s3.wasabisys.com", region: "us-east-1" },
  minio: { endpoint: "https://minio.example.com", region: "us-east-1" },
  oss: { endpoint: "https://s3.oss-cn-hangzhou.aliyuncs.com", region: "oss-cn-hangzhou" },
  cos: { endpoint: "https://cos.ap-guangzhou.myqcloud.com", region: "ap-guangzhou" },
};

const types = [
  { label: t("settings.typeS3"), value: "s3" },
  { label: t("settings.typeWebdav"), value: "webdav" },
  { label: t("settings.typeOpenlist"), value: "openlist" },
  { label: t("settings.typeOnedrive"), value: "onedrive" },
  { label: t("settings.typeGdrive"), value: "gdrive" },
];
function typeName(type: string) {
  if (type === "r2") return t("settings.typeR2");
  return types.find((item) => item.value === type)?.label || t("settings.storage");
}
function typeLabel(item: Row) {
  return typeName(item.type);
}

function applyTemplate(name: string) {
  const preset = templates[name];
  if (preset) Object.assign(editing.value, preset);
}

const formTouched = ref(false);
const formSubmitted = ref(false);
const oauthStorage = computed(() => editing.value.type === "onedrive" || editing.value.type === "gdrive");
const oauthCredentialsComplete = computed(() => {
  const { useOnlineApi, clientId, clientSecret, refreshToken } = editing.value;
  return Boolean(refreshToken.trim() && (useOnlineApi || (clientId.trim() && clientSecret.trim())));
});
const formError = computed(() => {
  if (!formTouched.value || step.value !== 2) return "";
  if (!String(editing.value.name || "").trim()) return t("create.nameRequired");
  if (String(editing.value.name).includes("/")) return t("create.noSlash");
  if (!String(editing.value.mountPath || "").trim()) return t("settings.mountPathRequired");
  if (formSubmitted.value && oauthStorage.value) {
    const { useOnlineApi, clientId, clientSecret, refreshToken } = editing.value;
    const saved = storages.value?.find((item) => item.id === editingId.value);
    const needsCredentials = !saved?.hasSecret || refreshToken.trim() ||
      (!useOnlineApi && (clientId.trim() || clientSecret.trim() || saved.config.useOnlineApi === true));
    if (needsCredentials && !oauthCredentialsComplete.value) {
      if (editing.value.type === "gdrive") {
        return t(useOnlineApi ? "settings.gdriveTokenRequired" : "settings.gdriveCredentialsRequired");
      }
      return t(useOnlineApi ? "settings.oneDriveTokenRequired" : "settings.oneDriveCredentialsRequired");
    }
  }
  return "";
});
function normalizeMountPath(value: unknown) {
  return String(value ?? "").trim().replace(/^\/+|\/+$/g, "").toLowerCase();
}
const save = async () => {
  if (saving.value || testingForm.value) return;
  formTouched.value = true;
  formSubmitted.value = true;
  editing.value.mountPath = normalizeMountPath(editing.value.mountPath);
  if (formError.value) return;
  saving.value = true;
  try {
    await $fetch(editingId.value ? `/api/storages/${editingId.value}` : "/api/storages", {
      method: editingId.value ? "PUT" : "POST", body: editing.value,
    });
    formOpen.value = false;
    toast.add({ title: t("settings.storageSaved"), color: "success" });
    await refresh();
  } catch (error) {
    reportError(error);
  } finally {
    saving.value = false;
  }
};

const testHintKeys: Record<string, string> = {
  credentials: "settings.testCredentials",
  bucket: "settings.testBucket",
  permission: "settings.testPermission",
  cors: "settings.testCors",
  unreachable: "settings.testUnreachable",
};
const testHint = (hint?: string, type?: string) => {
  if (type === "openlist") {
    if (hint === "credentials") return t("settings.openlistCredentials");
    if (hint === "permission") return t("settings.openlistPermission");
    if (hint === "openlistRoot") return t("settings.openlistRoot");
  }
  return t(testHintKeys[String(hint)] || "settings.testUnreachable");
};

async function testConnectionForm() {
  if (saving.value || testingForm.value) return;
  testingForm.value = true;
  const form = editing.value;
  try {
    const { type, endpoint, username, password, token, rootPrefix } = editing.value;
    const name = displayName(String(editing.value.name || "").trim()) || typeName(type);
    const res = await $fetch<{ ok: boolean; message?: string; refreshToken?: string }>("/api/storages/test", {
      method: "POST",
      body: oauthStorage.value
        ? { type, rootPrefix, ...(type === "gdrive" ? { rootFolderId: form.rootFolderId } : {}), useOnlineApi: form.useOnlineApi, clientId: form.clientId, clientSecret: form.clientSecret, refreshToken: form.refreshToken }
        : { type, endpoint, username, password, token, rootPrefix },
    });
    if (res.refreshToken && editing.value === form) form.refreshToken = res.refreshToken;
    toast.add({
      title: res.ok ? t("settings.testOk", { name }) : t("settings.testError", { name }),
      description: res.ok ? undefined : testHint(res.message, type),
      color: res.ok ? "success" : "error",
    });
  } catch (error) {
    reportError(error);
  } finally {
    testingForm.value = false;
  }
}

async function rowAction(id: string, work: () => Promise<void>) {
  if (rowBusy.value) return;
  rowBusy.value = id;
  try {
    await work();
    await refresh();
  } catch (error) {
    reportError(error);
  } finally {
    rowBusy.value = "";
  }
}

const testOne = (item: Row) => rowAction(item.id, async () => {
  const name = displayName(String(item.name || "")) || typeLabel(item);
  try {
    const res = await $fetch<{ ok: boolean; message?: string }>(`/api/storages/${item.id}/test`, { method: "POST" });
    toast.add({
      title: res.ok ? t("settings.testOk", { name }) : t("settings.testError", { name }),
      description: res.ok ? undefined : testHint(res.message, item.type),
      color: res.ok ? "success" : "error",
    });
  } catch (error) {
    toast.add({
      title: t("settings.testError", { name }),
      description: actionErrorMessage(error, t("settings.testUnreachable"), t("errors.serverBusy")),
      color: "error",
    });
  }
});

const toggle = (item: Row) => rowAction(item.id, async () => {
  await $fetch(`/api/storages/${item.id}`, { method: "PUT", body: { enabled: !item.enabled } });
  toast.add({ title: t(item.enabled ? "feedback.storageDisabled" : "feedback.storageEnabled"), color: "success" });
});

const toggleSidebar = (item: Row) => rowAction(item.id, async () => {
  const showInSidebar = item.showInSidebar === false;
  await $fetch(`/api/storages/${item.id}`, { method: "PUT", body: { showInSidebar } });
  toast.add({
    title: t(showInSidebar ? "feedback.storageSidebarShown" : "feedback.storageSidebarHidden"),
    color: "success",
  });
});

const remove = () => rowAction(deleting.value, async () => {
  await $fetch(`/api/storages/${deleting.value}`, { method: "DELETE" });
  deleteOpen.value = false;
  toast.add({ title: t("feedback.storageRemoved"), color: "success" });
});

function actions(item: Row) {
  const entries: {
    label: string;
    checked?: boolean;
    onSelect: () => void | Promise<void>;
  }[] = [{ label: t("settings.testConnection"), onSelect: () => testOne(item) }];
  if (item.id !== "primary") entries.push(
    { label: t("operations.edit"), onSelect: () => openForm(item) },
    { label: t("settings.showInSidebar"), checked: item.showInSidebar !== false, onSelect: () => toggleSidebar(item) },
    { label: t(item.enabled ? "operations.disable" : "operations.enable"), onSelect: () => toggle(item) },
    { label: t("common.delete"), onSelect: () => { deleting.value = item.id; deletingName.value = displayName(item.name); deleteOpen.value = true; } },
  );
  return entries;
}

function status(item: Row) {
  if (!item.enabled) return t("operations.disabled");
  const key = item.status === "ok" ? "Ok" : item.status === "error" ? "Error" : "Unknown";
  return t(`settings.status${key}`);
}
</script>

<template>
  <div class="folder-panel space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <SectionTitle icon="lucide:hard-drive" :title="t('settings.storages')" :count="storages?.length">
        <InfoHint :label="t('operations.storageInfo')">{{ t("operations.storageHelp") }}</InfoHint>
      </SectionTitle>
      <UButton icon="lucide:plus" color="primary" variant="solid" @click="openForm()">{{ t("settings.addStorage") }}</UButton>
    </div>

    <USkeleton v-if="pending && !storages" class="h-24 w-full rounded-md" />
    <p v-if="loadError" role="alert" class="text-sm text-error">{{ actionErrorMessage(loadError, t("errors.generic"), t("errors.serverBusy")) }}</p>
    <ul class="folder-item-grid">
      <li v-for="item in storages || []" :key="item.id" class="min-w-0 rounded-2xl border border-default p-4 sm:p-6">
        <div class="flex min-h-11 min-w-0 items-center gap-2">
          <UTooltip :text="typeLabel(item)">
            <span class="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
              <Icon :name="storageTypeIcon(item.type)" class="size-5" />
            </span>
          </UTooltip>
          <StatusDot
            :label="status(item)"
            :tone="!item.enabled ? 'off' : item.status === 'ok' ? 'ok' : item.status === 'error' ? 'error' : 'off'"
          />
          <span class="min-w-0 flex-1 wrap-anywhere text-sm font-medium" :title="displayName(item.name)">{{ displayName(item.name) }}</span>
          <AppDropdownMenu
            :items="actions(item)"
          >
            <UButton icon="lucide:ellipsis" color="neutral" variant="ghost" :aria-label="t('operations.actions')" :loading="rowBusy === item.id" :disabled="!!rowBusy" />
          </AppDropdownMenu>
        </div>
        <div class="mt-2 flex items-center gap-2">
          <div class="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted" role="presentation">
            <div
              v-if="ratio(item) != null"
              class="h-full rounded-full bg-(--folder-accent)"
              :style="{ width: `${ratio(item)}%` }"
            />
          </div>
          <span class="shrink-0 text-xs text-muted tabular-nums">{{ usage(item) }}</span>
        </div>
      </li>
    </ul>

    <UModal v-model:open="deleteOpen" :title="t('settings.deleteStorage')" :description="t('operations.confirmStorage', { name: deletingName })">
      <template #footer>
        <UButton color="neutral" variant="outline" @click="deleteOpen = false">{{ t("common.cancel") }}</UButton>
        <UButton color="error" variant="solid" :loading="rowBusy === deleting" @click="remove">{{ t("operations.remove") }}</UButton>
      </template>
    </UModal>
    <UModal v-model:open="formOpen" :title="t(editingId ? 'operations.edit' : 'settings.addStorage')">
      <template #body>
        <fieldset v-if="step === 1" class="grid gap-2">
          <legend class="mb-2 text-sm font-medium">{{ t("operations.storageType") }}</legend>
          <button
            v-for="type in types"
            :key="type.value"
            type="button"
            :aria-pressed="editing.type === type.value"
            class="flex min-h-11 w-full items-center gap-3 rounded-md border px-3 text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            :class="editing.type === type.value
              ? 'border-primary bg-primary/10 text-primary hover:bg-primary/15'
              : 'border-default hover:border-primary/50 hover:bg-primary/5'"
            @click="editing.type = type.value"
          >
            <Icon :name="storageTypeIcon(type.value)" class="size-5 shrink-0" aria-hidden="true" />
            <span class="flex-1">{{ type.label }}</span>
            <Icon v-if="editing.type === type.value" name="lucide:check" class="size-5 shrink-0" aria-hidden="true" />
          </button>
        </fieldset>
        <form v-else id="storage-form" class="folder-form grid gap-3" @submit.prevent="save">
          <p v-if="formError" class="text-sm text-error">{{ formError }}</p>
          <UFormField :label="t('operations.name')">
            <UInput v-model="editing.name" class="w-full" required @input="formTouched = true" />
          </UFormField>
          <UFormField :label="t('settings.mountPath')">
            <UInput v-model="editing.mountPath" class="w-full" required @input="formTouched = true" />
          </UFormField>
          <USwitch v-model="editing.showInSidebar" :label="t('settings.showInSidebar')" />
          <template v-if="editing.type === 's3'">
            <UFormField :label="t('settings.preset')">
              <USelect
                v-model="editing.template" @update:model-value="applyTemplate"
                :items="Object.keys(templates).map((key) => ({ label: key, value: key }))"
                class="w-full"
              />
            </UFormField>
            <UFormField :label="t('settings.endpoint')"><UInput v-model="editing.endpoint" class="w-full" /></UFormField>
            <UFormField :label="t('settings.region')"><UInput v-model="editing.region" class="w-full" /></UFormField>
            <UFormField :label="t('settings.bucketName')"><UInput v-model="editing.bucket" class="w-full" /></UFormField>
            <UFormField :label="t('settings.accessKey')"><UInput v-model="editing.accessKeyId" autocomplete="off" class="w-full" /></UFormField>
            <UFormField :label="t('settings.secretKey')">
              <template v-if="editingId" #hint>
                <InfoHint :label="t('settings.keepSecret')">{{ t("settings.keepSecret") }}</InfoHint>
              </template>
              <UInput v-model="editing.secretAccessKey" type="password" autocomplete="off" class="w-full" />
            </UFormField>
          </template>
          <template v-else-if="editing.type === 'openlist'">
            <UFormField :label="t('settings.openlistEndpoint')">
              <UInput v-model="editing.endpoint" type="url" required class="w-full" />
            </UFormField>
            <UFormField :label="t('settings.username')">
              <UInput v-model="editing.username" autocomplete="off" class="w-full" />
            </UFormField>
            <UFormField :label="t('settings.davPassword')">
              <UInput v-model="editing.password" type="password" autocomplete="new-password" class="w-full" />
            </UFormField>
            <UFormField :label="t('settings.openlistToken')">
              <UInput v-model="editing.token" type="password" autocomplete="off" class="w-full" />
            </UFormField>
            <UFormField :label="t('settings.rootPrefix')">
              <template #hint>
                <InfoHint :label="t('settings.openlistToken')">{{ t(editingId ? "settings.keepSecret" : "settings.openlistAuthHelp") }}</InfoHint>
              </template>
              <UInput v-model="editing.rootPrefix" class="w-full" />
            </UFormField>
            <UButton
              type="button" color="neutral" variant="outline" class="justify-self-start"
              :loading="testingForm"
              :disabled="!editing.endpoint || !(editing.token || (editing.username && editing.password))"
              @click="testConnectionForm"
            >{{ t("settings.testConnection") }}</UButton>
          </template>
          <template v-else-if="editing.type === 'webdav'">
            <UFormField :label="t('settings.endpoint')"><UInput v-model="editing.endpoint" class="w-full" /></UFormField>
            <UFormField :label="t('settings.username')"><UInput v-model="editing.username" autocomplete="off" class="w-full" /></UFormField>
            <UFormField :label="t('settings.davPassword')">
              <UInput v-model="editing.password" type="password" autocomplete="off" class="w-full" />
            </UFormField>
            <UFormField :label="t('settings.rootPrefix')"><UInput v-model="editing.rootPrefix" class="w-full" /></UFormField>
          </template>
          <template v-else>
            <USwitch
              v-if="oauthStorage"
              v-model="editing.useOnlineApi"
              :label="t('settings.oneDriveOnline')"
              :description="editing.useOnlineApi ? t(editing.type === 'gdrive' ? 'settings.gdriveOnlineHelp' : 'settings.oneDriveOnlineHelp') : undefined"
              :disabled="testingForm"
            />
            <template v-if="!editing.useOnlineApi">
              <UFormField :label="t('settings.clientId')"><UInput v-model="editing.clientId" autocomplete="off" class="w-full" :disabled="testingForm" /></UFormField>
              <UFormField :label="t('settings.clientSecret')">
                <UInput v-model="editing.clientSecret" type="password" autocomplete="off" class="w-full" :disabled="testingForm" />
              </UFormField>
            </template>
            <UFormField :label="t('settings.refreshToken')">
              <template v-if="oauthStorage && editingId" #hint>
                <InfoHint :label="t('settings.keepSecret')">{{ t("settings.keepSecret") }}</InfoHint>
              </template>
              <UInput v-model="editing.refreshToken" type="password" autocomplete="off" class="w-full" :disabled="testingForm" />
            </UFormField>
            <UFormField :label="t('settings.rootPrefix')"><UInput v-model="editing.rootPrefix" class="w-full" /></UFormField>
            <UFormField v-if="editing.type === 'gdrive'" :label="t('settings.rootFolderId')">
              <template v-if="editingId" #hint>
                <InfoHint :label="t('settings.keepSecret')">{{ t("settings.keepSecret") }}</InfoHint>
              </template>
              <UInput v-model="editing.rootFolderId" class="w-full" />
            </UFormField>
            <UButton
              v-if="oauthStorage"
              type="button" color="neutral" variant="outline" class="justify-self-start"
              :loading="testingForm" :disabled="!oauthCredentialsComplete || saving"
              @click="testConnectionForm"
            >{{ t("settings.testConnection") }}</UButton>
          </template>
        </form>
      </template>
      <template #footer>
        <UButton v-if="step === 1" color="primary" variant="solid" :disabled="!editing.type" @click="step = 2">{{ t("operations.next") }}</UButton>
        <template v-else>
          <UButton v-if="!editingId" color="neutral" variant="outline" type="button" :disabled="testingForm" @click="step = 1">{{ t("operations.back") }}</UButton>
          <UButton color="neutral" variant="outline" type="button" @click="formOpen = false">{{ t("common.cancel") }}</UButton>
          <UButton type="submit" form="storage-form" color="primary" variant="solid" :loading="saving" :disabled="testingForm">{{ t(editingId ? "common.save" : "common.submit") }}</UButton>
        </template>
      </template>
    </UModal>
  </div>
</template>
