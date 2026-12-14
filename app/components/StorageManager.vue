<script setup lang="ts">
const { t } = useI18n();
const toast = useToast();
const { data: storages, refresh } = await useFetch("/api/storages");
const defaults = () => ({
  name: "",
  mountPath: "",
  type: "",
  template: "",
  endpoint: "",
  region: "us-west-000",
  bucket: "",
  accessKeyId: "",
  secretAccessKey: "",
  forcePathStyle: true,
  username: "",
  password: "",
  rootPrefix: "",
  clientId: "",
  clientSecret: "",
  refreshToken: "",
  rootFolderId: "",
});
const editing = ref<Record<string, any>>(defaults());
const saving = ref(false);
const formOpen = ref(false);
const step = ref(1);
const editingId = ref("");
const deleting = ref("");
const deleteOpen = ref(false);
const { data: bucket } = await useFetch("/api/bucket");
type Row = NonNullable<typeof storages.value>[number];
function usage(item: Row) {
  const bytes = item.id === "primary" ? bucket.value?.size : item.usedBytes;
  return bytes == null ? "—" : formatBytes(bytes);
}

function openForm(item?: Row) {
  editingId.value = item?.id || "";
  editing.value = item ? { ...defaults(), ...item.config, type: item.type, name: item.name, mountPath: item.mountPath } : defaults();
  step.value = item ? 2 : 1;
  formOpen.value = true;
}

const reportError = (error: any) => toast.add({
  title: error?.data?.message || t("errors.generic"), color: "error",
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
  { label: t("settings.typeOnedrive"), value: "onedrive" },
  { label: t("settings.typeGdrive"), value: "gdrive" },
];

function applyTemplate(name: string) {
  const preset = templates[name];
  if (preset) Object.assign(editing.value, preset);
}

const formTouched = ref(false);
const formError = computed(() => {
  if (!formTouched.value || step.value !== 2) return "";
  if (!String(editing.value.name || "").trim()) return t("create.nameRequired");
  if (String(editing.value.name).includes("/")) return t("create.noSlash");
  if (!String(editing.value.mountPath || "").trim()) return t("settings.mountPathRequired");
  return "";
});
const save = async () => {
  formTouched.value = true;
  if (formError.value) return;
  saving.value = true;
  try {
    await $fetch(editingId.value ? `/api/storages/${editingId.value}` : "/api/storages", {
      method: editingId.value ? "PUT" : "POST", body: editing.value,
    });
    formOpen.value = false;
    toast.add({ title: t("common.success"), color: "success" });
    await refresh();
  } catch (e: any) {
    toast.add({ title: e?.data?.message || t("errors.generic"), color: "error" });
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
const testHint = (hint?: string) =>
  t(testHintKeys[String(hint)] || "settings.testUnreachable");

const testOne = async (id: string) => {
  try {
    const res = await $fetch<{ ok: boolean; message?: string }>(`/api/storages/${id}/test`, {
      method: "POST",
    });
    toast.add({
      title: res.ok ? t("settings.statusOk") : t("settings.statusError"),
      description: res.ok ? undefined : testHint(res.message),
      color: res.ok ? "success" : "error",
    });
    await refresh();
  } catch {
    toast.add({
      title: t("settings.statusError"),
      description: t("settings.testUnreachable"),
      color: "error",
    });
  }
};

async function toggle(item: Row) {
  try {
    await $fetch(`/api/storages/${item.id}`, { method: "PUT", body: { enabled: !item.enabled } });
    await refresh();
  } catch (error) {
    reportError(error);
  }
}

async function remove() {
  try {
    await $fetch(`/api/storages/${deleting.value}`, { method: "DELETE" });
    deleteOpen.value = false;
    await refresh();
  } catch (error) {
    reportError(error);
  }
}

function actions(item: Row) {
  const entries = [{ label: t("settings.testConnection"), onSelect: () => testOne(item.id) }];
  if (item.id !== "primary") entries.push(
    { label: t("operations.edit"), onSelect: () => openForm(item) },
    { label: t(item.enabled ? "operations.disable" : "operations.enable"), onSelect: () => toggle(item) },
    { label: t("common.delete"), onSelect: () => { deleting.value = item.id; deleteOpen.value = true; } },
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
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-1">
        <h3 class="text-lg font-medium">{{ t("settings.storages") }}</h3>
        <UPopover>
          <UButton icon="lucide:info" color="neutral" variant="ghost" :aria-label="t('operations.storageInfo')" />
          <template #content>
            <p class="max-w-72 p-3 text-sm">{{ t("operations.storageHelp") }}</p>
          </template>
        </UPopover>
      </div>
      <UButton icon="lucide:plus" @click="openForm()">{{ t("settings.addStorage") }}</UButton>
    </div>

    <ul class="divide-y divide-default rounded-md border border-default">
      <li v-for="item in storages || []" :key="item.id"
        class="grid h-14 grid-cols-[minmax(0,1fr)_5rem_4rem_auto] items-center gap-1 px-2 sm:gap-3 sm:px-4">
        <div class="flex min-w-0 items-center gap-2">
          <UTooltip :text="status(item)">
            <span tabindex="0" role="img" :aria-label="status(item)" class="size-2 shrink-0 rounded-full"
              :class="!item.enabled ? 'bg-neutral-400' : item.status === 'ok' ? 'bg-success' : item.status === 'error' ? 'bg-error' : 'bg-neutral-400'" />
          </UTooltip>
          <span class="truncate text-sm font-medium" :title="item.name">{{ item.name }}</span>
        </div>
        <span class="truncate text-xs text-muted">{{ types.find(type => type.value === item.type)?.label || item.type.toUpperCase() }}</span>
        <span class="truncate text-xs text-muted">{{ usage(item) }}</span>
        <UDropdownMenu :items="actions(item)">
          <UButton icon="lucide:ellipsis" color="neutral" variant="ghost" :aria-label="t('operations.actions')" />
        </UDropdownMenu>
      </li>
    </ul>

    <UModal v-model:open="deleteOpen" :title="t('settings.deleteStorage')" :description="t('operations.confirmStorage')">
      <template #footer>
        <UButton color="error" @click="remove">{{ t("common.delete") }}</UButton>
      </template>
    </UModal>
    <UModal v-model:open="formOpen" :title="t(editingId ? 'operations.edit' : 'settings.addStorage')">
      <template #body>
        <div v-if="step === 1" class="space-y-3">
          <UFormField :label="t('operations.storageType')">
            <USelect v-model="editing.type" :items="types" class="w-full" />
          </UFormField>
          <UButton :disabled="!editing.type" @click="step = 2">{{ t("operations.next") }}</UButton>
        </div>
        <form v-else class="grid gap-3 [&_input]:w-full" @submit.prevent="save">
          <p v-if="formError" class="text-sm text-red-500">{{ formError }}</p>
          <UInput v-model="editing.name" :placeholder="t('operations.name')" :aria-label="t('operations.name')" required @input="formTouched = true" />
          <UInput v-model="editing.mountPath" :placeholder="t('settings.mountPath')" :aria-label="t('settings.mountPath')" required @input="formTouched = true" />
      <template v-if="editing.type === 's3'">
        <USelect
          v-model="editing.template" @update:model-value="applyTemplate"
          :items="Object.keys(templates).map((key) => ({ label: key, value: key }))"
        />
        <UInput v-model="editing.endpoint" :placeholder="t('settings.endpoint')" />
        <UInput v-model="editing.region" :placeholder="t('settings.region')" />
        <UInput v-model="editing.bucket" :placeholder="t('settings.bucketName')" />
        <UInput v-model="editing.accessKeyId" :placeholder="t('settings.accessKey')" autocomplete="off" />
        <UInput v-model="editing.secretAccessKey" type="password" :placeholder="t('settings.secretKey')" autocomplete="off" />
      </template>
      <template v-else-if="editing.type === 'webdav'">
        <UInput v-model="editing.endpoint" :placeholder="t('settings.endpoint')" />
        <UInput v-model="editing.username" :placeholder="t('settings.username')" autocomplete="off" />
        <UInput v-model="editing.password" type="password" :placeholder="t('settings.davPassword')" autocomplete="off" />
        <UInput v-model="editing.rootPrefix" :placeholder="t('settings.rootPrefix')" />
      </template>
      <template v-else>

        <UInput v-model="editing.clientId" :placeholder="t('settings.clientId')" autocomplete="off" />
        <UInput v-model="editing.clientSecret" type="password" :placeholder="t('settings.clientSecret')" autocomplete="off" />
        <UInput v-model="editing.refreshToken" type="password" :placeholder="t('settings.refreshToken')" autocomplete="off" />
        <UInput v-model="editing.rootPrefix" :placeholder="t('settings.rootPrefix')" />
        <UInput
          v-if="editing.type === 'gdrive'"
          v-model="editing.rootFolderId"
          :placeholder="t('settings.rootFolderId')"
        />
      </template>
          <div class="flex gap-2">
            <UButton v-if="!editingId" color="neutral" variant="outline" @click="step = 1">{{ t("operations.back") }}</UButton>
            <UButton type="submit" :loading="saving">{{ t("common.submit") }}</UButton>
          </div>
        </form>
      </template>
    </UModal>
  </div>
</template>
