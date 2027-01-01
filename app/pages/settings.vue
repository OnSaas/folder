<script setup lang="ts">
import { normalizeRelease } from "#shared/release";

const { t } = useI18n();
const route = useRoute();
const release = normalizeRelease(useRuntimeConfig().public);
const versionLabel = release.version === "dev"
  ? release.version
  : `${release.version} · ${release.commit.slice(0, 8)}`;

const sections = computed(() => [
  { key: "general", label: t("settings.sectionGeneral"), icon: "lucide:settings-2" },
  { key: "retention", label: t("retention.title"), icon: "lucide:history" },
  { key: "autoclean", label: t("settings.sectionAutoclean"), icon: "lucide:eraser" },
  { key: "notifications", label: t("webhooks.title"), icon: "lucide:bell" },
  { key: "mcp", label: t("settings.mcpTitle"), icon: "lucide:plug" },
  { key: "sync-defaults", label: t("settings.sectionSync"), icon: "lucide:sliders-horizontal" },
]);

// WebDAV and storage management used to live here as in-page sections.
const legacyHashPages: Record<string, string> = {
  dav: "/webdav-settings",
  webdav: "/webdav-settings",
  storage: "/storage",
};

const active = ref("general");
const applyHash = () => {
  const hash = (route.hash || "").replace(/^#/, "");
  const legacy = legacyHashPages[hash];
  if (legacy) {
    navigateTo(legacy, { replace: true });
    return;
  }
  const key = hash === "backup" ? "sync-defaults" : hash;
  active.value = sections.value.some((section) => section.key === key) ? key : "general";
  if (hash === "backup" && active.value === "sync-defaults") {
    navigateTo({ hash: "#sync-defaults" }, { replace: true });
  }
};
onMounted(applyHash);
watch(() => route.hash, () => {
  if (route.path === "/settings") applyHash();
});

const select = (key: string) => {
  active.value = key;
  navigateTo({ hash: `#${key}` }, { replace: true });
};

useSeoMeta({ title: t("settings.title") });
</script>
<template>
  <AppMain :title="t('settings.title')">
    <div class="flex min-w-0 flex-col gap-6 @min-[52rem]/content:flex-row @min-[52rem]/content:gap-10">
      <nav class="flex flex-wrap gap-1 @min-[52rem]/content:w-48 @min-[52rem]/content:shrink-0 @min-[52rem]/content:flex-col" :aria-label="t('settings.title')">
        <button
          v-for="section in sections"
          :key="section.key"
          type="button"
          :aria-current="active === section.key ? 'page' : undefined"
          :class="[
            'inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-left text-sm',
            active === section.key
              ? 'bg-muted font-semibold text-highlighted'
              : 'hover:bg-elevated',
          ]"
          @click="select(section.key)"
        >
          <Icon :name="section.icon" class="size-4 shrink-0 opacity-70" />
          <span class="min-w-0">{{ section.label }}</span>
        </button>
      </nav>

      <div class="flex min-w-0 max-w-3xl grow flex-col gap-8">
        <RetentionSettings v-if="active === 'retention'" />
        <AutocleanSettings v-if="active === 'autoclean'" />
        <section v-show="active === 'general'" class="folder-panel flex flex-col gap-4">
          <SectionTitle icon="lucide:settings-2" :title="t('settings.sectionGeneral')" />
          <ul class="divide-y divide-default">
            <li class="flex h-14 items-center gap-3">
              <Icon name="lucide:languages" class="size-4 shrink-0 text-muted" />
              <span class="min-w-0 flex-1 truncate text-sm">{{ t("settings.language") }}</span>
              <LanguageSwitcher />
            </li>
            <li class="flex h-14 items-center gap-3">
              <Icon name="lucide:sun-moon" class="size-4 shrink-0 text-muted" />
              <span class="min-w-0 flex-1 truncate text-sm">{{ t("theme.label") }}</span>
              <ColorMode />
            </li>
            <li class="flex h-14 items-center gap-3">
              <Icon name="lucide:tag" class="size-4 shrink-0 text-muted" />
              <span class="min-w-0 flex-1 truncate text-sm">{{ t("settings.version") }}</span>
              <span class="text-sm text-muted">{{ versionLabel }}</span>
            </li>
          </ul>
        </section>

        <template v-if="active === 'notifications'">
          <WebhookSettings />
          <TelegramSettings />
        </template>
        <McpSettings v-if="active === 'mcp'" />

        <IndexSettings v-if="active === 'general'" />

        <section v-if="active === 'sync-defaults'">
          <SyncDefaults />
        </section>
      </div>
    </div>
  </AppMain>
</template>
