<script setup lang="ts">
type DavCredentialView = {
  id: string;
  note: string;
  lastUsedAt: number | null;
  enabled: boolean;
  legacy: boolean;
  viewable: boolean;
  password: string | null;
};

type DavSettingsView = {
  username: string;
  credentials: DavCredentialView[];
};

const { t, locale } = useI18n();
const { ask } = useConfirm();

const note = ref("");
const customPassword = ref("");
const saving = ref<"username" | "row" | "save" | "generate">();
const error = ref("");
const visible = ref<Record<string, boolean>>({});
const editingId = ref("");
const editNote = ref("");
const editPassword = ref("");
const passwordFormOpen = ref(false);
const passwordFormMode = ref<"create" | "edit">("create");
const usernameDraft = ref("");
const toast = useAppToast();
const { copyText, copying } = useClipboardFeedback();

const notify = (key: string) => toast.add({ title: t(key), color: "success" });

const davUrl = computed(() => {
  if (!import.meta.client) return "/dav";
  return `${window.location.origin}/dav`;
});
const webdavUrl = computed(() => {
  if (!import.meta.client) return "/webdav";
  return `${window.location.origin}/webdav`;
});
const rcloneSnippet = computed(
  () =>
    `[folder]\ntype = webdav\nurl = ${davUrl.value}\nvendor = other\nuser = ${username.value || "<username>"}\npass = <password>`
);
const windowsHint = computed(() => t("settings.davExampleWindows", { url: davUrl.value }));
const macHint = computed(() => t("settings.davExampleMac", { url: davUrl.value }));

const { data: dav, error: davLoadError } = useFetch<DavSettingsView>("/api/user/dav", { lazy: true });
usernameDraft.value = dav.value?.username ?? "";
watch(() => dav.value?.username, (name) => {
  if (typeof name === "string") usernameDraft.value = name;
});
const username = computed(() => dav.value?.username ?? "");
const editingCredential = computed(() =>
  dav.value?.credentials.find((item) => item.id === editingId.value) ?? null
);
const createPassword = async (generate: boolean) => {
  if (saving.value || !note.value.trim()) return;
  if (!generate && !customPassword.value) return;
  saving.value = generate ? "generate" : "save";
  error.value = "";
  try {
    const result = await $fetch<{ settings: DavSettingsView; password: string }>("/api/user/dav-password", {
      method: "POST",
      body: generate
        ? { note: note.value, generate: true }
        : { note: note.value, password: customPassword.value },
    });
    dav.value = result.settings;
    const created = result.settings.credentials.at(-1);
    if (created?.password) visible.value = { ...visible.value, [created.id]: true };
    note.value = "";
    customPassword.value = "";
    passwordFormOpen.value = false;
    notify("feedback.davCreated");
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
    toast.add({ title: error.value, color: "error" });
  } finally {
    saving.value = undefined;
  }
};

const changePassword = async (id: string, enabled?: boolean) => {
  if (saving.value) return;
  if (enabled === undefined) {
    const confirmed = await ask({
      title: t("settings.davDeleteTitle"),
      description: t("settings.davDeleteConfirm", { note: dav.value?.credentials.find(c => c.id === id)?.note ?? "" }),
      confirmLabel: t("common.delete"),
      danger: true,
    });
    if (!confirmed || saving.value) return;
  }
  saving.value = "row";
  error.value = "";
  try {
    dav.value = await $fetch<DavSettingsView>(`/api/user/dav-password/${encodeURIComponent(id)}`, {
      method: enabled === undefined ? "DELETE" : "PATCH",
      body: enabled === undefined ? undefined : { enabled },
    });
    notify(enabled === undefined ? "feedback.davRemoved" : enabled ? "feedback.davEnabled" : "feedback.davDisabled");
    if (enabled === undefined && editingId.value === id) {
      editingId.value = "";
      passwordFormOpen.value = false;
    }
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
    toast.add({ title: error.value, color: "error" });
  } finally {
    saving.value = undefined;
  }
};

const openCreate = () => {
  note.value = "";
  customPassword.value = "";
  error.value = "";
  passwordFormMode.value = "create";
  passwordFormOpen.value = true;
};

const beginEdit = (credential: DavCredentialView) => {
  editingId.value = credential.id;
  editNote.value = credential.note;
  editPassword.value = credential.password ?? "";
  error.value = "";
  passwordFormMode.value = "edit";
  passwordFormOpen.value = true;
};

const saveEdit = async () => {
  const credential = editingCredential.value;
  if (!credential || saving.value || !editNote.value.trim()) return;
  saving.value = "save";
  error.value = "";
  try {
    const body: { note: string; password?: string } = { note: editNote.value };
    if (editPassword.value && editPassword.value !== (credential.password ?? "")) {
      body.password = editPassword.value;
    }
    dav.value = await $fetch<DavSettingsView>(`/api/user/dav-password/${encodeURIComponent(credential.id)}`, {
      method: "PATCH",
      body,
    });
    if (body.password) visible.value = { ...visible.value, [credential.id]: true };
    editingId.value = "";
    passwordFormOpen.value = false;
    notify("feedback.davSaved");
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
    toast.add({ title: error.value, color: "error" });
  } finally {
    saving.value = undefined;
  }
};

const regenerate = async () => {
  const credential = editingCredential.value;
  if (!credential || saving.value || !editNote.value.trim()) return;
  saving.value = "generate";
  error.value = "";
  try {
    dav.value = await $fetch<DavSettingsView>(`/api/user/dav-password/${encodeURIComponent(credential.id)}`, {
      method: "PATCH",
      body: { note: editNote.value, generate: true },
    });
    const updated = dav.value?.credentials.find((item) => item.id === credential.id);
    editPassword.value = updated?.password ?? "";
    if (updated?.password) visible.value = { ...visible.value, [credential.id]: true };
    notify("feedback.davSaved");
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
    toast.add({ title: error.value, color: "error" });
  } finally {
    saving.value = undefined;
  }
};

const credentialActions = (credential: DavCredentialView) => [
  { label: t("settings.davEdit"), disabled: saving.value, onSelect: () => beginEdit(credential) },
  {
    label: t(credential.enabled ? "settings.davDisable" : "settings.davEnable"),
    disabled: saving.value,
    onSelect: () => { void changePassword(credential.id, !credential.enabled); },
  },
  {
    label: t("settings.davDelete"),
    disabled: saving.value,
    onSelect: () => { void changePassword(credential.id); },
  },
];

const toggleVisible = (id: string) => {
  visible.value = { ...visible.value, [id]: !visible.value[id] };
};

const saveUsername = async () => {
  const next = usernameDraft.value.trim();
  if (saving.value || !next || next === dav.value?.username) return;
  saving.value = "username";
  error.value = "";
  try {
    const result = await $fetch<{ username: string }>("/api/user/dav", {
      method: "PATCH",
      body: { username: next },
    });
    if (dav.value) dav.value = { ...dav.value, username: result.username };
    usernameDraft.value = result.username;
    notify("feedback.davUsernameSaved");
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
    toast.add({ title: error.value, color: "error" });
  } finally {
    saving.value = undefined;
  }
};
</script>
<template>
  <section class="folder-panel flex min-w-0 flex-col gap-4">
    <div class="flex items-center gap-1 text-sm font-medium">
      <span>{{ t("settings.davExamples") }}</span>
      <InfoHint :label="t('settings.davExamples')">
        <p>{{ t("settings.davHint") }}</p>
        <p class="break-all"><span class="font-medium">{{ t("settings.davExampleWindowsTitle") }}</span> {{ windowsHint }}</p>
        <p class="break-all"><span class="font-medium">{{ t("settings.davExampleMacTitle") }}</span> {{ macHint }}</p>
        <p class="font-medium">{{ t("settings.davExampleRcloneTitle") }}</p>
        <pre class="font-mono text-xs whitespace-pre-wrap break-all">{{ rcloneSnippet }}</pre>
      </InfoHint>
    </div>
    <CopyField :label="t('settings.davPrimary')" :value="davUrl" :display-value="formatDavAddress(davUrl)" wrap />
    <CopyField :label="t('settings.davAlias')" :value="webdavUrl" :display-value="formatDavAddress(webdavUrl)" wrap />
    <p v-if="davLoadError" role="alert" class="text-sm text-error">{{ actionErrorMessage(davLoadError, t("errors.generic"), t("errors.serverBusy")) }}</p>
    <template v-if="dav">
      <form class="folder-form flex min-w-0 flex-col gap-2" @submit.prevent="saveUsername">
        <UFormField :label="t('settings.davUsername')" class="min-w-0" :ui="{ labelWrapper: 'justify-start gap-1' }">
          <template #hint>
            <InfoHint :label="t('settings.davUsername')">{{ t("settings.davUsernameHint") }}</InfoHint>
          </template>
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <UInput v-model="usernameDraft" maxlength="128" autocomplete="off" spellcheck="false" class="min-w-28 flex-1" />
            <div class="flex gap-2">
              <UButton type="button" icon="lucide:copy" color="neutral" variant="outline" :aria-label="t('settings.copy')" :disabled="!usernameDraft.trim()" :loading="copying" @click="copyText(usernameDraft.trim())" />
              <UButton type="submit" color="primary" variant="solid" :loading="saving === 'username'" :disabled="!!saving || !usernameDraft.trim() || usernameDraft.trim() === dav.username">
                {{ t("settings.saveDav") }}
              </UButton>
            </div>
          </div>
        </UFormField>
      </form>

      <div class="mt-2 flex flex-wrap items-center justify-between gap-2">
        <SectionTitle as="h3" icon="lucide:key-round" :title="t('settings.davPasswords')" :count="dav.credentials.length" />
        <UButton icon="lucide:plus" color="primary" variant="solid" @click="openCreate">
          {{ t("settings.davAdd") }}
        </UButton>
      </div>
      <ul v-if="dav.credentials.length" class="divide-y divide-default">
        <li v-for="credential in dav.credentials" :key="credential.id" class="flex min-h-16 min-w-0 flex-wrap items-center gap-2 px-3 py-2">
          <StatusDot
            :label="t(credential.enabled ? 'settings.davEnabled' : 'settings.davDisabled')"
            :tone="credential.enabled ? 'ok' : 'off'"
          />
          <div class="min-w-0 flex-1">
            <p class="wrap-anywhere text-sm font-medium">{{ credential.note || t("settings.davDefault") }}</p>
            <p class="truncate text-xs text-muted">
              <time v-if="credential.lastUsedAt !== null" :datetime="new Date(credential.lastUsedAt).toISOString()">
                {{ formatRelative(credential.lastUsedAt, t, locale, Date.now(), { alwaysRelative: true }) }}
              </time>
              <span v-else>{{ t("settings.davNeverUsed") }}</span>
            </p>
          </div>
          <template v-if="credential.password">
            <span v-if="!visible[credential.id]" aria-hidden="true" class="hidden font-mono text-xs @min-[36rem]/content:inline">••••••••</span>
            <span class="order-last w-full wrap-anywhere font-mono text-xs @min-[36rem]/content:order-none @min-[36rem]/content:w-auto" v-show="visible[credential.id]">{{ credential.password }}</span>
            <UButton type="button" size="xs" color="neutral" variant="ghost" :icon="visible[credential.id] ? 'lucide:eye-off' : 'lucide:eye'" :aria-pressed="Boolean(visible[credential.id])" :aria-label="t(visible[credential.id] ? 'settings.davHide' : 'settings.davShow')" @click="toggleVisible(credential.id)" />
            <UButton type="button" size="xs" color="neutral" variant="ghost" icon="lucide:copy" :aria-label="t('settings.copy')" :loading="copying" @click="copyText(credential.password)" />
          </template>
          <span v-else class="max-w-28 truncate text-xs text-muted" :title="t(credential.legacy ? 'settings.davLegacyHidden' : 'settings.davUnavailable')">
            {{ t(credential.legacy ? "settings.davLegacyHidden" : "settings.davUnavailable") }}
          </span>
          <AppDropdownMenu
            :items="credentialActions(credential)"
          >
            <UButton icon="lucide:ellipsis" color="neutral" variant="ghost" :aria-label="t('operations.actions')" :disabled="!!saving" :loading="saving === 'row'" />
          </AppDropdownMenu>
        </li>
      </ul>
      <EmptyState v-else icon="lucide:key-round" :text="t('settings.davEmpty')" />
      <p v-if="error && !passwordFormOpen" role="alert" class="text-sm text-error">{{ error }}</p>

      <UModal v-model:open="passwordFormOpen" :title="passwordFormMode === 'create' ? t('settings.davAdd') : t('settings.davEdit')">
        <template #body>
          <form id="dav-create-form" v-if="passwordFormMode === 'create'" class="folder-form flex min-w-0 flex-col gap-3" @submit.prevent="createPassword(false)">
            <UFormField :label="t('settings.davNote')" class="min-w-0">
              <UInput v-model="note" :maxlength="120" required class="w-full" />
            </UFormField>
            <UFormField :label="t('settings.davPassword')" class="min-w-0">
              <UInput v-model="customPassword" autocomplete="new-password" spellcheck="false" class="w-full" />
            </UFormField>
            <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
          </form>
          <form v-else id="dav-edit-form" class="folder-form flex min-w-0 flex-col gap-3" @submit.prevent="saveEdit()">
            <UFormField :label="t('settings.davNote')" class="min-w-0">
              <UInput v-model="editNote" :maxlength="120" required class="w-full" />
            </UFormField>
            <UFormField :label="t('settings.davPassword')" class="min-w-0">
              <template #hint>
                <InfoHint :label="t('settings.davPassword')">{{ t("settings.davKeepPassword") }}</InfoHint>
              </template>
              <UInput
                v-model="editPassword"
                autocomplete="new-password"
                spellcheck="false"
                class="w-full"
                :placeholder="editingCredential?.password ? '' : t('settings.davLegacyHidden')"
              />
            </UFormField>
            <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
          </form>
        </template>
        <template #footer>
          <template v-if="passwordFormMode === 'create'">
            <UButton type="button" color="neutral" variant="outline" @click="passwordFormOpen = false">
              {{ t("settings.davCancel") }}
            </UButton>
            <UButton type="button" color="primary" variant="outline" :disabled="!!saving || !note.trim()" :loading="saving === 'generate'" @click="createPassword(true)">
              {{ t("settings.davGenerate") }}
            </UButton>
            <UButton type="submit" form="dav-create-form" color="primary" variant="solid" :loading="saving === 'save'" :disabled="!!saving || !note.trim() || !customPassword">
              {{ t("settings.saveDav") }}
            </UButton>
          </template>
          <template v-else>
            <UButton type="button" color="neutral" variant="outline" @click="passwordFormOpen = false">
              {{ t("settings.davCancel") }}
            </UButton>
            <UButton type="button" color="neutral" variant="outline" :disabled="!!saving || !editNote.trim()" :loading="saving === 'generate'" @click="regenerate()">
              {{ t("settings.davGenerate") }}
            </UButton>
            <UButton type="submit" form="dav-edit-form" color="primary" variant="solid" :loading="saving === 'save'" :disabled="!!saving || !editNote.trim()">
              {{ t("settings.saveDav") }}
            </UButton>
          </template>
        </template>
      </UModal>
    </template>
  </section>
</template>
