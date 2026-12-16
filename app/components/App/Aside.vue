<script setup lang="ts">
import { isAsideItemActive } from "~/utils/aside";

const route = useRoute();
const { aside } = useAside();
const { t } = useI18n();

const { data: storages } = await useFetch("/api/storages");

const statusColor = (status?: string) =>
  status === "ok" ? "bg-success" : status === "error" ? "bg-error" : "bg-(--ui-text-muted)";

type NavItem = {
  label: string;
  icon: string;
  to: string;
  status?: string;
  readOnly?: boolean;
};

const mounts = computed(() =>
  (storages.value || []).filter((item) => item.id !== "primary" && item.enabled)
);

const groups = computed(() => {
  const places = {
    key: "places",
    items: [
      { label: t("navigation.home"), icon: "lucide:home", to: "/" },
      { label: t("navigation.recent"), icon: "lucide:clock", to: "/recent" },
      { label: t("navigation.favorites"), icon: "lucide:star", to: "/favorites" },
    ] as NavItem[],
  };
  const library = {
    key: "library",
    items: [
      { label: t("operations.sync"), icon: "lucide:refresh-cw", to: "/sync" },
      { label: t("navigation.trash"), icon: "lucide:trash", to: "/trash" },
      { label: t("navigation.settings"), icon: "lucide:settings", to: "/settings#general" },
    ] as NavItem[],
  };
  const list = [places];
  if (mounts.value.length) {
    list.push({
      key: "storage",
      items: mounts.value.map((mount) => ({
        label: displayName(mount.name),
        icon: "lucide:hard-drive",
        to: `/mount/${mount.mountPath}/`,
        status: mount.status,
        readOnly: mount.readOnly,
      })),
    });
  }
  list.push(library);
  return list;
});

const isActive = (to: string) => isAsideItemActive(to, route.path, route.hash);
</script>

<template>
  <div
    id="app-aside"
    :class="[
      'fixed top-14 bottom-0 left-0 z-[8] flex w-56 flex-col overflow-y-auto border-r border-default bg-muted px-3 py-4 transition-transform duration-150 ease-out max-sm:top-[calc(3.5rem_+_env(safe-area-inset-top))] max-sm:max-w-[calc(100vw-3rem)] max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]',
      aside ? 'translate-x-0' : '-translate-x-full',
    ]"
  >
    <div class="flex min-h-0 flex-1 flex-col">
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
          class="flex min-h-11 min-w-0 items-center gap-2 rounded-md px-2 text-sm sm:min-h-9"
          :class="isActive(item.to) ? 'bg-primary/10 font-medium text-primary' : 'text-default hover:bg-elevated'"
        >
          <Icon :name="item.icon" class="size-4 shrink-0" />
          <span
            v-if="item.status"
            :class="['size-1.5 shrink-0 rounded-full', statusColor(item.status)]"
            aria-hidden="true"
          />
          <span class="truncate">{{ item.label }}</span>
          <span v-if="item.readOnly" class="ml-auto shrink-0 text-xs text-muted">{{ t("settings.readOnly") }}</span>
        </NuxtLink>
      </div>
    </div>

    <div class="mt-4 shrink-0">
      <Usage />
    </div>
  </div>
</template>
