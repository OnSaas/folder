<script setup lang="ts">
import { useClipboard } from "@vueuse/core";

const { t } = useI18n();
const route = useRoute();

const sections = computed(() => [
  { key: "general", label: t("settings.sectionGeneral"), icon: "lucide:settings-2" },
  { key: "dav", label: t("settings.sectionDav"), icon: "lucide:plug" },
  { key: "storage", label: t("settings.sectionStorage"), icon: "lucide:hard-drive" },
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

const username = ref("");
const password = ref("");
const saving = ref(false);
const error = ref("");
const copiedUser = ref(false);
const copiedPass = ref(false);
const showPass = ref(false);
const davOpen = ref(false);
let userTimer: ReturnType<typeof setTimeout> | undefined;
let passTimer: ReturnType<typeof setTimeout> | undefined;
const toast = useToast();
const { copy, isSupported } = useClipboard({ legacy: true });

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

const { data: dav, refresh } = await useFetch("/api/user/dav");
watch(
  dav,
  (value) => {
    if (!value) return;
    username.value = value.username || "";
    password.value = value.password || "";
  },
  { immediate: true }
);

const davReady = computed(() => Boolean(dav.value?.enabled));
const davActions = computed(() => [
  { label: t("settings.editDav"), onSelect: () => { error.value = ""; davOpen.value = true; } },
]);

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

const copyValue = async (text: string) => {
  try {
    if (isSupported.value) await copy(text);
    else if (!fallbackCopy(text)) return false;
  } catch {
    if (!fallbackCopy(text)) return false;
  }
  toast.add({ title: t("settings.copied"), color: "success" });
  return true;
};

const copyUsername = async () => {
  if (!(await copyValue(username.value))) return;
  copiedUser.value = true;
  if (userTimer) clearTimeout(userTimer);
  userTimer = setTimeout(() => {
    copiedUser.value = false;
  }, 2000);
};

const copyPassword = async () => {
  if (!(await copyValue(password.value))) return;
  copiedPass.value = true;
  if (passTimer) clearTimeout(passTimer);
  passTimer = setTimeout(() => {
    copiedPass.value = false;
  }, 2000);
};

onBeforeUnmount(() => {
  if (userTimer) clearTimeout(userTimer);
  if (passTimer) clearTimeout(passTimer);
});

const davTouched = ref(false);
const davIssue = () => {
  if (!username.value.trim()) return t("settings.davUsernameRequired");
  if (password.value.length < 8) return t("settings.davPasswordShort");
  return "";
};
watch([username, password], () => {
  if (!davTouched.value) return;
  error.value = davIssue();
});
const saveDav = async () => {
  davTouched.value = true;
  error.value = davIssue();
  if (error.value) return;
  saving.value = true;
  try {
    await $fetch("/api/user/dav-password", {
      method: "POST",
      body: { username: username.value, password: password.value },
    });
    davOpen.value = false;
    toast.add({ title: t("common.success"), color: "success" });
    await refresh();
  } catch (e: any) {
    error.value = e?.data?.message || t("errors.generic");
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
          <ul class="divide-y divide-default rounded-md border border-default">
            <li class="grid h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2 sm:px-4">
              <div class="flex min-w-0 items-center gap-2">
                <span
                  tabindex="0"
                  role="img"
                  :aria-label="davReady ? t('settings.statusOk') : t('settings.davNotSet')"
                  class="size-2 shrink-0 rounded-full"
                  :class="davReady ? 'bg-success' : 'bg-neutral-400'"
                />
                <span class="truncate text-sm font-medium">{{ username || t("settings.davNotSet") }}</span>
              </div>
              <UDropdownMenu :items="davActions">
                <UButton icon="lucide:ellipsis" color="neutral" variant="ghost" :aria-label="t('operations.actions')" />
              </UDropdownMenu>
            </li>
          </ul>
          <UModal v-model:open="davOpen" :title="t('settings.editDav')">
            <template #body>
              <form class="grid gap-3" @submit.prevent="saveDav">
                <UFormField :label="t('settings.davUsername')" :error="error">
                  <UInput v-model="username" autocomplete="off" class="w-full" @input="davTouched = true">
                    <template #trailing>
                      <UButton
                        :icon="copiedUser ? 'lucide:check' : 'lucide:copy'"
                        color="neutral"
                        variant="ghost"
                        size="xs"
                        :aria-label="t('settings.copy')"
                        @click="copyUsername"
                      />
                    </template>
                  </UInput>
                </UFormField>
                <UFormField :label="t('settings.davPassword')">
                  <UInput v-model="password" :type="showPass ? 'text' : 'password'" autocomplete="off" class="w-full" @input="davTouched = true">
                    <template #trailing>
                      <UButton
                        :icon="showPass ? 'lucide:eye-off' : 'lucide:eye'"
                        color="neutral"
                        variant="ghost"
                        size="xs"
                        :aria-label="t(showPass ? 'settings.hideSecret' : 'settings.showSecret')"
                        @click="showPass = !showPass"
                      />
                      <UButton
                        :icon="copiedPass ? 'lucide:check' : 'lucide:copy'"
                        color="neutral"
                        variant="ghost"
                        size="xs"
                        :aria-label="t('settings.copy')"
                        @click="copyPassword"
                      />
                    </template>
                  </UInput>
                </UFormField>
                <UButton type="submit" :loading="saving">{{ t("settings.saveDav") }}</UButton>
              </form>
            </template>
          </UModal>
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
