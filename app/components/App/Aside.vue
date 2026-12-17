<script setup lang="ts">
import { buildAsideGroups, isAsideItemActive, selectAsideMounts } from "~/utils/aside";
import type { AsideMount } from "~/utils/aside";

const route = useRoute();
const { aside } = useAside();
const { t } = useI18n();

const { data: storages } = await useFetch("/api/storages", { key: "storages" });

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
      'fixed top-14 bottom-0 left-0 z-[8] flex w-56 flex-col overflow-y-auto border-r border-default bg-muted px-3 py-4 transition-transform duration-150 ease-out max-sm:top-[calc(3.5rem_+_env(safe-area-inset-top))] max-md:max-w-[calc(100vw-3rem)] max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]',
      aside ? 'translate-x-0' : '-translate-x-full',
    ]"
  >
    <div class="flex flex-1 flex-col">
      <div
        v-for="(group, index) in groups"
        :key="group.key"
        :class="['flex flex-col gap-0.5', index > 0 ? 'mt-3 border-t border-default pt-3' : '']"
      >
        <NuxtLink
          v-for="item in group.items"
          :key="item.to"
          :to="item.to"
          :aria-current="isActive(item.to) ? 'page' : undefined"
          class="flex min-h-11 min-w-0 items-center gap-2 rounded-md px-2 text-sm min-[768px]:pointer-fine:min-h-9"
          :class="isActive(item.to) ? 'bg-primary/10 font-medium text-primary' : 'text-default hover:bg-elevated'"
        >
          <Icon :name="item.icon" class="size-4 shrink-0" />
          <span
            v-if="item.status"
            :class="['size-1.5 shrink-0 rounded-full', statusColor(item.status)]"
            aria-hidden="true"
          />
          <span class="truncate">{{ item.label }}</span>
          <span v-if="item.readOnly" class="ml-auto shrink-0 text-xs text-muted">{{ item.readOnlyLabel }}</span>
        </NuxtLink>
      </div>
    </div>

    <div class="mt-3 shrink-0 border-t border-default pt-3">
      <Usage />
    </div>
  </div>
</template>
