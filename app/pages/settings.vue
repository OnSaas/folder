<script setup lang="ts">
const { t } = useI18n();
const route = useRoute();

const sections = computed(() => [
  { key: "general", label: t("settings.sectionGeneral"), icon: "lucide:settings-2" },
  { key: "retention", label: t("retention.title"), icon: "lucide:history" },
  { key: "autoclean", label: t("settings.sectionAutoclean"), icon: "lucide:eraser" },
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
              'inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-md px-3 text-sm whitespace-nowrap',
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
      </nav>

      <div class="flex min-w-0 max-w-3xl grow flex-col gap-8">
        <RetentionSettings v-if="active === 'retention'" />
        <AutocleanSettings v-if="active === 'autoclean'" />
        <section v-show="active === 'general'" class="flex flex-col gap-4">
          <SectionTitle icon="lucide:settings-2" :title="t('settings.sectionGeneral')" />
          <ul class="divide-y divide-default rounded-md border border-default">
            <li class="flex h-14 items-center gap-3 px-3">
              <Icon name="lucide:languages" class="size-4 shrink-0 text-muted" />
              <span class="min-w-0 flex-1 truncate text-sm">{{ t("settings.language") }}</span>
              <LanguageSwitcher />
            </li>
            <li class="flex h-14 items-center gap-3 px-3">
              <Icon name="lucide:sun-moon" class="size-4 shrink-0 text-muted" />
              <span class="min-w-0 flex-1 truncate text-sm">{{ t("theme.label") }}</span>
              <ColorMode />
            </li>
          </ul>
        </section>

        <McpSettings v-if="active === 'mcp'" />

        <IndexSettings v-if="active === 'general'" />

        <section v-if="active === 'sync-defaults'">
          <SyncDefaults />
        </section>
      </div>
    </div>
  </AppMain>
</template>
