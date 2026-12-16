<script setup lang="ts">
import { useClipboard } from "@vueuse/core";

type DavCredentialView = {
  id: string;
  note: string;
  createdAt: number;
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
const route = useRoute();

const sections = computed(() => [
  { key: "general", label: t("settings.sectionGeneral"), icon: "lucide:settings-2" },
  { key: "dav", label: t("settings.sectionDav"), icon: "lucide:plug" },
  { key: "storage", label: t("settings.sectionStorage"), icon: "lucide:hard-drive" },
  { key: "retention", label: t("retention.title"), icon: "lucide:history" },
  { key: "autoclean", label: t("settings.sectionAutoclean"), icon: "lucide:eraser" },
  { key: "sync-defaults", label: t("settings.sectionSync"), icon: "lucide:sliders-horizontal" },
]);

const active = ref("general");
const applyHash = () => {
  const hash = (route.hash || "").replace(/^#/, "");
  const key = hash === "backup" ? "sync-defaults" : hash;
  active.value = sections.value.some((section) => section.key === key) ? key : "general";
  if (hash === "backup" && active.value === "sync-defaults") {
    navigateTo({ hash: "#sync-defaults" }, { replace: true });
  }
};
onMounted(applyHash);
watch(() => route.hash, applyHash);

const select = (key: string) => {
  active.value = key;
  navigateTo({ hash: `#${key}` }, { replace: true });
};

useSeoMeta({ title: t("settings.title") });

const note = ref("");
const customPassword = ref("");
const saving = ref(false);
const error = ref("");
const visible = ref<Record<string, boolean>>({});
const editingId = ref("");
const editNote = ref("");
const editPassword = ref("");
const passwordFormOpen = ref(false);
const passwordFormMode = ref<"create" | "edit">("create");
const usernameDraft = ref("");
const toast = useToast();
const { copy, isSupported } = useClipboard({ legacy: true });

const fallbackCopy = (text: string) => {
  const el = document.createElement("textarea");
  el.value = text;
  el.setAttribute("readonly", "");
  el.style.position = "fixed";
  el.style.left = "-9999px";
  document.body.appendChild(el);
  el.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(el);
  return ok;
};

const copyText = async (value: string) => {
  if (!value) return;
  try {
    if (isSupported.value) await copy(value);
    else if (!fallbackCopy(value)) return;
  } catch {
    if (!fallbackCopy(value)) return;
  }
  toast.add({ title: t("settings.copied"), color: "success" });
};

const failureMessage = (failure: unknown) => {
  const data = (failure as { data?: { message?: string } })?.data;
  return data?.message || t("errors.generic");
};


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

const { data: dav, error: davLoadError } = await useFetch<DavSettingsView>("/api/user/dav");
usernameDraft.value = dav.value?.username ?? "";
watch(() => dav.value?.username, (name) => {
  if (typeof name === "string") usernameDraft.value = name;
});
const username = computed(() => dav.value?.username ?? "");
const editingCredential = computed(() =>
  dav.value?.credentials.find((item) => item.id === editingId.value) ?? null
);
const dateFormatter = computed(() => new Intl.DateTimeFormat(locale.value, {
  dateStyle: "medium",
  timeStyle: "short",
}));
const formatDate = (timestamp: number) => dateFormatter.value.format(timestamp);

const createPassword = async (generate: boolean) => {
  if (saving.value || !note.value.trim()) return;
  if (!generate && !customPassword.value) return;
  saving.value = true;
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
  } catch (failure) {
    error.value = failureMessage(failure);
  } finally {
    saving.value = false;
  }
};

const changePassword = async (id: string, enabled?: boolean) => {
  if (saving.value) return;
  if (enabled === undefined) {
    const confirmed = await ask({
      title: t("settings.davDeleteTitle"),
      description: t("settings.davDeleteConfirm"),
      danger: true,
    });
    if (!confirmed || saving.value) return;
  }
  saving.value = true;
  error.value = "";
  try {
    dav.value = await $fetch<DavSettingsView>(`/api/user/dav-password/${encodeURIComponent(id)}`, {
      method: enabled === undefined ? "DELETE" : "PATCH",
      body: enabled === undefined ? undefined : { enabled },
    });
    if (enabled === undefined && editingId.value === id) {
      editingId.value = "";
      passwordFormOpen.value = false;
    }
  } catch (failure) {
    error.value = failureMessage(failure);
  } finally {
    saving.value = false;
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
  saving.value = true;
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
  } catch (failure) {
    error.value = failureMessage(failure);
  } finally {
    saving.value = false;
  }
};

const regenerate = async () => {
  const credential = editingCredential.value;
  if (!credential || saving.value || !editNote.value.trim()) return;
  saving.value = true;
  error.value = "";
  try {
    dav.value = await $fetch<DavSettingsView>(`/api/user/dav-password/${encodeURIComponent(credential.id)}`, {
      method: "PATCH",
      body: { note: editNote.value, generate: true },
    });
    const updated = dav.value?.credentials.find((item) => item.id === credential.id);
    editPassword.value = updated?.password ?? "";
    if (updated?.password) visible.value = { ...visible.value, [credential.id]: true };
  } catch (failure) {
    error.value = failureMessage(failure);
  } finally {
    saving.value = false;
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
  saving.value = true;
  error.value = "";
  try {
    const result = await $fetch<{ username: string }>("/api/user/dav", {
      method: "PATCH",
      body: { username: next },
    });
    if (dav.value) dav.value = { ...dav.value, username: result.username };
    usernameDraft.value = result.username;
  } catch (failure) {
    error.value = failureMessage(failure);
  } finally {
    saving.value = false;
  }
};
</script>
<template>
  <AppMain :title="t('settings.title')">
    <div class="flex min-w-0 flex-col gap-8 md:flex-row md:gap-10">
      <nav class="shrink-0 md:w-44" :aria-label="t('settings.title')">
        <div class="hidden flex-col gap-1 md:flex">
          <button
            v-for="section in sections"
            :key="section.key"
            type="button"
            :aria-current="active === section.key ? 'page' : undefined"
            :class="[
              'flex min-h-11 items-center gap-2 rounded-md px-3 text-left text-sm sm:min-h-9',
              active === section.key
                ? 'bg-primary/10 font-medium text-primary'
                : 'hover:bg-elevated',
            ]"
            @click="select(section.key)"
          >
            <Icon :name="section.icon" class="size-4 opacity-70" />
            {{ section.label }}
          </button>
        </div>
        <div class="flex gap-1 overflow-x-auto md:hidden max-sm:flex-wrap max-sm:overflow-x-visible">
          <button
            v-for="section in sections"
            :key="section.key"
            type="button"
            :aria-current="active === section.key ? 'page' : undefined"
            :class="[
              'min-h-11 shrink-0 rounded-md px-3 text-sm whitespace-nowrap',
              active === section.key
                ? 'bg-primary/10 font-medium text-primary'
                : 'hover:bg-elevated',
            ]"
            @click="select(section.key)"
          >
            {{ section.label }}
          </button>
        </div>
      </nav>

      <div class="flex min-w-0 max-w-3xl grow flex-col gap-8">
        <RetentionSettings v-if="active === 'retention'" />
        <AutocleanSettings v-if="active === 'autoclean'" />
        <section v-show="active === 'general'" class="flex flex-col gap-4">
          <h2 class="text-base font-medium">{{ t("settings.sectionGeneral") }}</h2>
          <ul class="divide-y divide-default rounded-md border border-default">
            <li class="flex h-14 items-center justify-between gap-3 px-4">
              <span class="text-sm max-sm:min-w-0 max-sm:truncate">{{ t("settings.language") }}</span>
              <LanguageSwitcher />
            </li>
            <li class="flex h-14 items-center justify-between gap-3 px-4">
              <span class="text-sm max-sm:min-w-0 max-sm:truncate">{{ t("theme.label") }}</span>
              <ColorMode />
            </li>
          </ul>
        </section>

        <section v-show="active === 'dav'" class="flex min-w-0 flex-col gap-4">
          <div class="flex items-center gap-1">
            <h2 class="text-base font-medium">{{ t("settings.dav") }}</h2>
            <UPopover>
              <UButton icon="lucide:info" color="neutral" variant="ghost" :aria-label="t('settings.davExamples')" />
              <template #content>
                <div class="max-w-80 space-y-2 p-3 text-sm">
                  <p>{{ t("settings.davHint") }}</p>
                  <p class="break-all"><span class="font-medium">{{ t("settings.davExampleWindowsTitle") }}</span> {{ windowsHint }}</p>
                  <p class="break-all"><span class="font-medium">{{ t("settings.davExampleMacTitle") }}</span> {{ macHint }}</p>
                  <p class="font-medium">{{ t("settings.davExampleRcloneTitle") }}</p>
                  <pre class="font-mono text-xs whitespace-pre-wrap break-all">{{ rcloneSnippet }}</pre>
                </div>
              </template>
            </UPopover>
          </div>
          <CopyField :label="t('settings.davPrimary')" :value="davUrl" />
          <CopyField :label="t('settings.davAlias')" :value="webdavUrl" />
          <p v-if="davLoadError" role="alert" class="text-sm text-error">{{ t("errors.generic") }}</p>
          <template v-if="dav">
            <form class="flex min-w-0 flex-col gap-2" @submit.prevent="saveUsername">
              <div class="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-end">
                <UFormField :label="t('settings.davUsername')" class="min-w-0 flex-1">
                  <UInput v-model="usernameDraft" maxlength="128" autocomplete="off" spellcheck="false" class="w-full" />
                </UFormField>
                <div class="flex gap-2">
                  <UButton type="button" variant="outline" :disabled="!usernameDraft.trim()" @click="copyText(usernameDraft.trim())">
                    {{ t("settings.copy") }}
                  </UButton>
                  <UButton type="submit" color="primary" variant="solid" :disabled="saving || !usernameDraft.trim() || usernameDraft.trim() === dav.username">
                    {{ t("settings.saveDav") }}
                  </UButton>
                </div>
              </div>
              <p class="text-xs text-muted">{{ t("settings.davUsernameHint") }}</p>
            </form>

            <div class="mt-2 flex flex-wrap items-center justify-between gap-2">
              <h3 class="text-sm font-medium">{{ t("settings.davPasswords") }}</h3>
              <UButton icon="lucide:plus" color="primary" variant="solid" @click="openCreate">
                {{ t("settings.davAdd") }}
              </UButton>
            </div>
            <ul v-if="dav.credentials.length" class="divide-y divide-default rounded-md border border-default">
              <li v-for="credential in dav.credentials" :key="credential.id" class="flex min-w-0 flex-col gap-3 p-3">
                <div class="flex min-w-0 items-start justify-between gap-2">
                  <div class="min-w-0">
                    <p class="text-sm font-medium break-words">{{ credential.note || t("settings.davDefault") }}</p>
                    <p class="text-xs text-muted">
                      <time :datetime="new Date(credential.createdAt).toISOString()">{{ formatDate(credential.createdAt) }}</time>
                    </p>
                  </div>
                  <div class="flex shrink-0 items-center gap-1">
                    <UBadge :color="credential.enabled ? 'success' : 'neutral'" variant="subtle">
                      {{ t(credential.enabled ? "settings.davEnabled" : "settings.davDisabled") }}
                    </UBadge>
                    <UDropdownMenu :items="credentialActions(credential)">
                      <UButton icon="lucide:ellipsis" color="neutral" variant="ghost" :aria-label="t('operations.actions')" />
                    </UDropdownMenu>
                  </div>
                </div>
                <div v-if="credential.password" class="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                  <p class="min-w-0 flex-1 rounded-md border border-default bg-muted px-3 py-2 font-mono text-sm break-all">
                    {{ visible[credential.id] ? credential.password : "••••••••" }}
                  </p>
                  <div class="flex gap-2">
                    <UButton type="button" size="sm" variant="outline" :aria-pressed="Boolean(visible[credential.id])" @click="toggleVisible(credential.id)">
                      {{ t(visible[credential.id] ? "settings.davHide" : "settings.davShow") }}
                    </UButton>
                    <UButton type="button" size="sm" variant="outline" @click="copyText(credential.password)">
                      {{ t("settings.copy") }}
                    </UButton>
                  </div>
                </div>
                <p v-else class="text-sm text-muted">
                  {{ t(credential.legacy ? "settings.davLegacyHidden" : "settings.davUnavailable") }}
                </p>
              </li>
            </ul>
            <p v-else class="text-sm text-muted">{{ t("settings.davEmpty") }}</p>
            <p v-if="error && !passwordFormOpen" role="alert" class="text-sm text-error">{{ error }}</p>

            <UModal v-model:open="passwordFormOpen" :title="passwordFormMode === 'create' ? t('settings.davAdd') : t('settings.davEdit')">
              <template #body>
                <form v-if="passwordFormMode === 'create'" class="flex min-w-0 flex-col gap-3" @submit.prevent="createPassword(false)">
                  <UFormField :label="t('settings.davNote')" class="min-w-0">
                    <UInput v-model="note" :maxlength="120" required class="w-full" />
                  </UFormField>
                  <UFormField :label="t('settings.davPassword')" class="min-w-0">
                    <UInput v-model="customPassword" autocomplete="new-password" spellcheck="false" class="w-full" />
                  </UFormField>
                  <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
                  <div class="flex flex-wrap justify-end gap-2">
                    <UButton type="button" color="neutral" variant="ghost" @click="passwordFormOpen = false">
                      {{ t("settings.davCancel") }}
                    </UButton>
                    <UButton type="button" color="primary" variant="outline" :disabled="saving || !note.trim()" @click="createPassword(true)">
                      {{ t("settings.davGenerate") }}
                    </UButton>
                    <UButton type="submit" color="primary" variant="solid" :disabled="saving || !note.trim() || !customPassword">
                      {{ t("settings.saveDav") }}
                    </UButton>
                  </div>
                </form>
                <form v-else class="flex min-w-0 flex-col gap-3" @submit.prevent="saveEdit()">
                  <UFormField :label="t('settings.davNote')" class="min-w-0">
                    <UInput v-model="editNote" :maxlength="120" required class="w-full" />
                  </UFormField>
                  <UFormField :label="t('settings.davPassword')" class="min-w-0">
                    <UInput
                      v-model="editPassword"
                      autocomplete="new-password"
                      spellcheck="false"
                      class="w-full"
                      :placeholder="editingCredential?.password ? '' : t('settings.davLegacyHidden')"
                    />
                  </UFormField>
                  <p class="text-xs text-muted">{{ t("settings.davKeepPassword") }}</p>
                  <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
                  <div class="flex flex-wrap justify-end gap-2">
                    <UButton type="button" color="neutral" variant="ghost" @click="passwordFormOpen = false">
                      {{ t("settings.davCancel") }}
                    </UButton>
                    <UButton type="button" variant="outline" :disabled="saving || !editNote.trim()" @click="regenerate()">
                      {{ t("settings.davGenerate") }}
                    </UButton>
                    <UButton type="submit" color="primary" variant="solid" :disabled="saving || !editNote.trim()">
                      {{ t("settings.saveDav") }}
                    </UButton>
                  </div>
                </form>
              </template>
            </UModal>
          </template>
        </section>

        <section v-if="active === 'storage'">
          <StorageManager />
        </section>

        <section v-if="active === 'sync-defaults'">
          <SyncDefaults />
        </section>
      </div>
    </div>
  </AppMain>
</template>
