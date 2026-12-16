<script setup lang="ts">
import { useEventListener } from "@vueuse/core";

const { t, locale } = useI18n();
const route = useRoute();

const sections = computed(() => [
  { key: "general", label: t("settings.sectionGeneral"), icon: "lucide:settings-2" },
  { key: "dav", label: t("settings.sectionDav"), icon: "lucide:plug" },
  { key: "storage", label: t("settings.sectionStorage"), icon: "lucide:hard-drive" },
  { key: "retention", label: t("retention.title"), icon: "lucide:history" },
  { key: "backup", label: t("settings.sectionSync"), icon: "lucide:archive" },
]);

const active = ref("general");
const applyHash = () => {
  const hash = (route.hash || "").replace(/^#/, "");
  active.value = sections.value.some((section) => section.key === hash) ? hash : "general";
};
onMounted(applyHash);
watch(() => route.hash, applyHash);

const select = (key: string) => {
  active.value = key;
  navigateTo({ hash: `#${key}` }, { replace: true });
};

useSeoMeta({ title: t("settings.title") });

const note = ref("");
const saving = ref(false);
const error = ref("");
const revealedPassword = ref("");
const revealOpen = computed({
  get: () => Boolean(revealedPassword.value),
  set: (open) => {
    if (!open) revealedPassword.value = "";
  },
});
watch(active, () => { revealedPassword.value = ""; });
// Let the reveal dialog handle Escape before the layout shortcut consumes it.
useEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !revealOpen.value) return;
  event.preventDefault();
  event.stopPropagation();
  revealOpen.value = false;
}, { capture: true });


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

const { data: dav, error: davLoadError } = await useFetch("/api/user/dav");
const username = computed(() => dav.value?.username ?? "");
const dateFormatter = computed(() => new Intl.DateTimeFormat(locale.value, {
  dateStyle: "medium",
  timeStyle: "short",
}));
const formatDate = (timestamp: number) => dateFormatter.value.format(timestamp);

const generatePassword = async () => {
  if (!note.value.trim() || saving.value) return;
  saving.value = true;
  error.value = "";
  try {
    const { settings, password } = await $fetch("/api/user/dav-password", {
      method: "POST",
      body: { note: note.value },
    });
    dav.value = settings;
    note.value = "";
    if (active.value === "dav") revealedPassword.value = password;
  } catch {
    error.value = t("errors.generic");
  } finally {
    saving.value = false;
  }
};

const changePassword = async (id: string, enabled?: boolean) => {
  if (saving.value) return;
  if (enabled === undefined && !window.confirm(t("settings.davDeleteConfirm"))) return;
  saving.value = true;
  error.value = "";
  try {
    dav.value = await $fetch(`/api/user/dav-password/${encodeURIComponent(id)}`, {
      method: enabled === undefined ? "DELETE" : "PATCH",
      body: enabled === undefined ? undefined : { enabled },
    });
  } catch {
    error.value = t("errors.generic");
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
        <div class="flex gap-1 overflow-x-auto md:hidden">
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
        <section v-show="active === 'general'" class="flex flex-col gap-4">
          <h2 class="text-base font-medium">{{ t("settings.sectionGeneral") }}</h2>
          <ul class="divide-y divide-default rounded-md border border-default">
            <li class="flex h-14 items-center justify-between gap-3 px-4">
              <span class="text-sm">{{ t("settings.language") }}</span>
              <LanguageSwitcher />
            </li>
            <li class="flex h-14 items-center justify-between gap-3 px-4">
              <span class="text-sm">{{ t("theme.label") }}</span>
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
            <CopyField
              :label="t('settings.davUsername')"
              :value="username"
              :hint="dav.legacyUsername ? t('settings.davLegacyUsername', { username: dav.legacyUsername }) : undefined"
            />

            <h3 class="mt-2 text-sm font-medium">{{ t("settings.davPasswords") }}</h3>
            <ul v-if="dav.credentials.length" class="divide-y divide-default rounded-md border border-default">
              <li v-for="credential in dav.credentials" :key="credential.id" class="flex items-center gap-3 p-3">
                <div class="min-w-0 flex-1">
                  <p class="text-sm font-medium break-words">{{ credential.note || t("settings.davDefault") }}</p>
                  <p class="text-xs text-muted">
                    <time :datetime="new Date(credential.createdAt).toISOString()">{{ formatDate(credential.createdAt) }}</time>
                  </p>
                </div>
                <UBadge :color="credential.enabled ? 'success' : 'neutral'" variant="subtle">
                  {{ t(credential.enabled ? "settings.davEnabled" : "settings.davDisabled") }}
                </UBadge>
                <UDropdownMenu :items="[
                  {
                    label: t(credential.enabled ? 'settings.davDisable' : 'settings.davEnable'),
                    onSelect: () => changePassword(credential.id, !credential.enabled),
                  },
                  { label: t('settings.davDelete'), color: 'error', onSelect: () => changePassword(credential.id) },
                ]">
                  <UButton
                    icon="lucide:ellipsis"
                    color="neutral"
                    variant="ghost"
                    :disabled="saving"
                    :aria-label="t('operations.actions') + ': ' + (credential.note || t('settings.davDefault'))"
                  />
                </UDropdownMenu>
              </li>
            </ul>
            <p v-else class="text-sm text-muted">{{ t("settings.davEmpty") }}</p>

            <form class="flex flex-col gap-3 sm:flex-row sm:items-end" @submit.prevent="generatePassword">
              <UFormField :label="t('settings.davNote')" class="min-w-0 flex-1">
                <UInput v-model="note" :maxlength="120" required class="w-full" />
              </UFormField>
              <UButton type="submit" :loading="saving" :disabled="!note.trim()" class="justify-center">
                {{ t("settings.davGenerate") }}
              </UButton>
            </form>
            <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>

            <UModal v-model:open="revealOpen" :title="t('settings.davGenerated')" :description="t('settings.davRevealHint')">
              <template #body>
                <CopyField :label="t('settings.davPassword')" :value="revealedPassword" wrap />
              </template>
            </UModal>
          </template>
        </section>

        <section v-if="active === 'storage'">
          <StorageManager />
        </section>

        <section v-if="active === 'backup'">
          <BackupPolicy />
        </section>
      </div>
    </div>
  </AppMain>
</template>
