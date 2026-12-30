<script setup lang="ts">
import { buildAsideGroups, isAsideItemActive, selectAsideMounts } from "~/utils/aside";
import type { AsideMount } from "~/utils/aside";

const route = useRoute();
const { aside, close } = useAside();
const { t } = useI18n();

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
    :inert="!aside"
    :class="[
      'fixed top-14 bottom-0 left-0 z-[8] flex w-(--folder-sidebar) flex-col overflow-y-auto border-r border-default bg-elevated px-6 pt-6 pb-6 transition-transform duration-150 ease-out max-sm:top-[calc(3.5rem_+_env(safe-area-inset-top))] max-md:max-w-[calc(100vw-3rem)] max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]',
      aside ? 'translate-x-0' : '-translate-x-full',
    ]"
  >
    <div class="mb-6 flex shrink-0 items-center gap-2">
      <NuxtLink to="/" class="flex min-w-0 flex-1 items-center gap-2 font-semibold text-highlighted">
        <Logo />
        Folder
      </NuxtLink>
      <UButton icon="lucide:panel-left-close" variant="ghost" color="neutral" square
        class="size-11 md:size-10" :aria-label="t('header.closeSidebar')" aria-controls="app-aside"
        data-aside-toggle @click="close" />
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
          class="folder-aside-link"
          :title="item.label"
        >
          <Icon :name="item.icon" class="size-4 shrink-0" />
          <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
          <span
            v-if="item.status"
            :class="['size-1.5 shrink-0 rounded-full', statusColor(item.status)]"
            aria-hidden="true"
          />
          <span v-if="item.readOnly" class="shrink-0 text-xs text-muted">{{ item.readOnlyLabel }}</span>
        </NuxtLink>
      </div>
    </nav>

    <div class="mt-3 shrink-0 border-t border-default pt-3">
      <Usage />
    </div>
  </div>
</template>
