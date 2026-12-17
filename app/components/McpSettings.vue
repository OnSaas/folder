<script setup lang="ts">
type KeyView = {
  id: string;
  note: string;
  createdAt: number;
  enabled: boolean;
  key: string | null;
};

const { t } = useI18n();
const { ask } = useConfirm();
const toast = useAppToast();
const { copyText } = useClipboardFeedback();
const requestUrl = useRequestURL();
const endpoint = new URL("/mcp", requestUrl).href;
const config = JSON.stringify({
  mcpServers: {
    folder: { type: "http", url: endpoint, headers: { Authorization: "Bearer <MCP_KEY>" } },
  },
}, null, 2);

const { data, status, refresh } = useFetch<{ keys: KeyView[] }>("/api/user/mcp-keys", { server: false });
const visible = ref(new Set<string>());
const formOpen = ref(false);
const configOpen = ref(false);
const note = ref("");
const custom = ref("");
const busy = ref(false);
const error = ref("");

async function save(method: "POST" | "PATCH" | "DELETE", id?: string, body?: Record<string, unknown>) {
  if (busy.value) return false;
  busy.value = true;
  error.value = "";
  try {
    data.value = await $fetch<{ keys: KeyView[] }>(
      "/api/user/mcp-keys" + (id ? "/" + encodeURIComponent(id) : ""), { method, body },
    );
    toast.add({ title: t("settings.mcpSaved"), color: "success" });
    return true;
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
    return false;
  } finally {
    busy.value = false;
  }
}

function closeForm() {
  formOpen.value = false;
  note.value = "";
  custom.value = "";
}

async function createKey() {
  if (!note.value.trim()) return;
  if (await save("POST", undefined, { note: note.value, ...(custom.value ? { key: custom.value } : {}) })) {
    closeForm();
  }
}

async function removeKey(id: string) {
  if (!await ask({
    title: t("settings.mcpDelete"),
    description: t("settings.mcpDeleteHint"),
    danger: true,
  })) return;
  if (await save("DELETE", id)) visible.value.delete(id);
}

function toggleVisibility(id: string) {
  if (visible.value.has(id)) visible.value.delete(id);
  else visible.value.add(id);
}
</script>

<template>
  <section class="flex min-w-0 flex-col gap-4">
    <div class="flex items-center justify-between gap-3">
      <SectionTitle icon="lucide:plug" :title="t('settings.mcpTitle')" />
      <InfoHint :label="t('settings.mcpTitle')">{{ t("settings.mcpHint") }}</InfoHint>
    </div>

    <CopyField :label="t('settings.mcpEndpoint')" :value="endpoint" wrap />

    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="text-sm font-medium">{{ t("settings.mcpKeys") }}</h3>
      <UButton v-if="!formOpen" icon="lucide:plus" size="sm" :disabled="status !== 'success' || busy" @click="formOpen = true">
        {{ t("settings.mcpNew") }}
      </UButton>
    </div>
    <form v-if="formOpen" class="grid min-w-0 gap-3 rounded-md border border-default bg-elevated/40 p-3" @submit.prevent="createKey">
      <UFormField :label="t('settings.davNote')" required>
        <UInput v-model="note" :maxlength="120" class="w-full" required />
      </UFormField>
      <UFormField :label="t('settings.mcpCustom')">
        <UInput v-model="custom" class="w-full" type="password" :maxlength="128" autocomplete="new-password" />
        <template #hint>
          <InfoHint :label="t('settings.mcpCustom')">{{ t("settings.mcpKeyFormat") }}</InfoHint>
        </template>
      </UFormField>
      <div class="flex justify-end gap-2">
        <UButton color="neutral" variant="ghost" type="button" :disabled="busy" @click="closeForm">{{ t("settings.mcpCancel") }}</UButton>
        <UButton type="submit" :loading="busy" :disabled="!note.trim()">{{ t(custom ? "settings.mcpSave" : "settings.mcpGenerate") }}</UButton>
      </div>
    </form>

    <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
    <div v-if="status === 'error'" class="flex items-center gap-2 text-sm text-error" role="alert">
      {{ t("errors.generic") }}
      <UButton size="xs" color="neutral" variant="outline" @click="refresh()">{{ t("settings.mcpRetry") }}</UButton>
    </div>
    <p v-else-if="status === 'pending'" role="status" class="text-sm text-muted">{{ t("settings.mcpLoading") }}</p>
    <p v-else-if="!data?.keys.length" class="rounded-md border border-dashed border-default px-3 py-5 text-sm text-muted">
      {{ t("settings.mcpEmpty") }}
    </p>
    <ul v-else class="divide-y divide-default rounded-md border border-default">
      <li v-for="row in data.keys" :key="row.id" class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-3">
        <div class="min-w-0 flex-1 basis-32">
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span class="text-sm font-medium break-all">{{ row.note }}</span>
            <UBadge size="sm" variant="soft" :color="row.enabled ? 'primary' : 'neutral'">
              {{ t(row.enabled ? "settings.davEnabled" : "settings.davDisabled") }}
            </UBadge>
          </div>
          <p v-if="row.key" class="mt-1 break-all font-mono text-xs text-muted">
            {{ visible.has(row.id) ? row.key : "••••••••••••••••" }}
          </p>
          <p v-else class="mt-1 text-xs text-muted">{{ t("settings.mcpUnavailable") }}</p>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <UButton v-if="row.key" size="sm" color="neutral" variant="ghost"
            :icon="visible.has(row.id) ? 'lucide:eye-off' : 'lucide:eye'"
            :aria-label="t(visible.has(row.id) ? 'settings.davHide' : 'settings.davShow')"
            @click="toggleVisibility(row.id)" />
          <UButton v-if="row.key" size="sm" icon="lucide:copy" color="neutral" variant="ghost"
            :aria-label="t('settings.copy')" @click="copyText(row.key)" />
          <UButton size="sm" color="neutral" variant="ghost" :disabled="busy" @click="save('PATCH', row.id, { enabled: !row.enabled })">
            {{ t(row.enabled ? "settings.davDisable" : "settings.davEnable") }}
          </UButton>
          <UButton size="sm" color="error" variant="ghost" icon="lucide:trash-2"
            :disabled="busy" :aria-label="t('settings.davDelete')" @click="removeKey(row.id)" />
        </div>
      </li>
    </ul>

    <div class="rounded-md border border-default">
      <div class="flex items-center justify-between gap-2 px-3 py-2">
        <UButton size="sm" color="neutral" variant="ghost" :aria-expanded="configOpen"
          :aria-label="t(configOpen ? 'settings.mcpConfigCollapse' : 'settings.mcpConfigExpand')"
          :trailing-icon="configOpen ? 'lucide:chevron-up' : 'lucide:chevron-down'"
          @click="configOpen = !configOpen">
          {{ t("settings.mcpConfig") }}
        </UButton>
        <UButton v-if="configOpen" size="sm" icon="lucide:copy" color="neutral" variant="ghost" @click="copyText(config)">
          {{ t("settings.copy") }}
        </UButton>
      </div>
      <pre v-if="configOpen" class="whitespace-pre-wrap break-all border-t border-default bg-elevated/45 p-3 text-xs leading-relaxed sm:text-sm">{{ config }}</pre>
    </div>
  </section>
</template>
