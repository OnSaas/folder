<script setup lang="ts">
import { useMediaQuery } from "@vueuse/core";
import { buildAsideGroups, DESKTOP_ASIDE_QUERY, isAsideItemActive, selectAsideMounts } from "~/utils/aside";
import type { AsideMount } from "~/utils/aside";

const route = useRoute();
const { aside, toggle } = useAside();
const { t } = useI18n();
const isDesktop = useMediaQuery(DESKTOP_ASIDE_QUERY);
const toggleLabel = computed(() =>
  aside.value ? t("header.closeSidebar") : t("header.openSidebar")
);

const { data: storages } = useStorages({ poll: true });

const statusColor = (status?: string) =>
  status === "ok" ? "bg-success" : status === "error" ? "bg-error" : "bg-(--ui-text-muted)";

const mounts = computed<AsideMount[]>(() =>
  selectAsideMounts(storages.value || [])
);

const groups = computed(() =>
  buildAsideGroups(
    {
      home: t("navigation.home"),
      recent: t("navigation.recent"),
      favorites: t("navigation.favorites"),
      sync: t("operations.sync"),
      webdav: t("navigation.webdav"),
      storageManage: t("navigation.storageManage"),
      trash: t("navigation.trash"),
      settings: t("navigation.settings"),
      readOnly: t("settings.readOnly"),
    },
    mounts.value,
    displayName
  )
);

const isActive = (to: string) => isAsideItemActive(to, route.path, route.hash);
</script>

<template>
  <div
    id="app-aside"
    :inert="!aside && !isDesktop"
    :class="[
      'fixed top-0 bottom-0 left-0 z-20 flex w-(--folder-sidebar) flex-col overflow-y-auto border-r border-default bg-elevated px-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-6 transition-[width,transform] duration-150 ease-out max-md:max-w-[calc(100vw-3rem)] max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]',
      aside ? 'translate-x-0' : '-translate-x-full md:w-16 md:translate-x-0 md:px-2',
    ]"
  >
    <div :class="['mb-6 flex shrink-0 items-center gap-2', !aside && 'md:flex-col']">
      <NuxtLink
        to="/"
        :class="['flex min-w-0 flex-1 items-center gap-2 font-semibold text-highlighted', !aside && 'md:flex-none md:justify-center']"
        title="Folder"
      >
        <Logo />
        <span :class="!aside && 'md:hidden'">Folder</span>
      </NuxtLink>
      <UButton
        :icon="aside ? 'lucide:panel-left-close' : 'lucide:panel-left'"
        variant="ghost"
        color="neutral"
        square
        class="size-11 md:size-10"
        :aria-label="toggleLabel"
        :aria-expanded="aside"
        aria-controls="app-aside"
        data-aside-toggle
        @click="toggle"
      />
    </div>
    <nav class="flex flex-1 flex-col gap-2">
      <div
        v-for="(group, index) in groups"
        :key="group.key"
        :class="[
          'flex shrink-0 flex-col gap-0.5',
          index > 0 && 'border-t border-default pt-2',
          group.key === 'system' && 'mt-auto',
        ]"
      >
        <NuxtLink
          v-for="item in group.items"
          :key="item.to"
          :to="item.to"
          :aria-current="isActive(item.to) ? (group.key === 'storage' && route.path.replace(/\/$/, '') !== item.to.replace(/\/$/, '') ? 'location' : 'page') : undefined"
          :class="['folder-aside-link', !aside && 'md:justify-center md:px-0']"
          :title="item.label"
        >
          <Icon :name="item.icon" class="size-4 shrink-0" />
          <span :class="['min-w-0 flex-1 truncate', !aside && 'md:hidden']">{{ item.label }}</span>
          <span
            v-if="item.status"
            :class="['size-1.5 shrink-0 rounded-full', statusColor(item.status), !aside && 'md:hidden']"
            aria-hidden="true"
          />
          <span v-if="item.readOnly" :class="['shrink-0 text-xs text-muted', !aside && 'md:hidden']">{{ item.readOnlyLabel }}</span>
        </NuxtLink>
      </div>
    </nav>

    <div :class="['mt-3 shrink-0 border-t border-default pt-3', !aside && 'md:hidden']">
      <Usage />
    </div>
  </div>
</template>
