<script setup lang="ts">
import { isAsideItemActive } from "~/utils/aside";

const route = useRoute();
const { aside } = useAside();
const { t } = useI18n();

const { data: storages } = await useFetch("/api/storages");

const statusColor = (status?: string) =>
  status === "ok" ? "bg-green-500" : status === "error" ? "bg-red-500" : "bg-neutral-400";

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
  const files = {
    key: "files",
    title: t("navigation.groupFiles"),
    items: [
      { label: t("navigation.home"), icon: "lucide:home", to: "/" },
      { label: t("navigation.recent"), icon: "lucide:clock", to: "/recent" },
      { label: t("navigation.favorites"), icon: "lucide:star", to: "/favorites" },
      { label: t("navigation.published"), icon: "lucide:globe", to: "/published" },
    ] as NavItem[],
  };
  const sync = {
    key: "sync",
    title: t("navigation.groupSync"),
    items: [
      { label: t("operations.sync"), icon: "lucide:refresh-cw", to: "/sync" },
      { label: t("operations.transfers"), icon: "lucide:arrow-left-right", to: "/transfers" },
    ] as NavItem[],
  };
  const system = {
    key: "system",
    title: t("navigation.groupSystem"),
    items: [
      { label: t("navigation.trash"), icon: "lucide:trash", to: "/trash" },
      { label: t("navigation.settings"), icon: "lucide:settings", to: "/settings#general" },
    ] as NavItem[],
  };
  const list = [files];
  if (mounts.value.length) {
    list.push({
      key: "storage",
      title: t("navigation.groupStorage"),
      items: mounts.value.map((mount) => ({
        label: mount.name,
        icon: "lucide:hard-drive",
        to: `/mount/${mount.mountPath}/`,
        status: mount.status,
        readOnly: mount.readOnly,
      })),
    });
  }
  list.push(sync, system);
  return list;
});

const isActive = (to: string) => isAsideItemActive(to, route.path, route.hash);
</script>

<template>
  <div
    id="app-aside"
    :class="[
      'border-r border-neutral-100 dark:border-neutral-700/50 h-screen px-4 pt-24 pb-12 fixed top-0 bottom-0 left-0 z-8 bg-white dark:bg-neutral-950 overflow-y-auto transition-all duration-200 ease-in-out w-60',
      aside ? 'translate-x-0' : '-translate-x-full',
    ]"
  >
    <div class="flex flex-col gap-5">
      <div v-for="group in groups" :key="group.key" class="flex flex-col gap-1">
        <p class="px-2 text-xs uppercase tracking-wide opacity-50">{{ group.title }}</p>
        <NuxtLink
          v-for="item in group.items"
          :key="item.to"
          :to="item.to"
          :aria-current="isActive(item.to) ? 'page' : undefined"
          class="flex h-9 min-w-0 items-center gap-2 rounded-md px-2 text-sm hover:bg-elevated"
          :class="{ 'bg-elevated font-medium': isActive(item.to) }"
        >
          <Icon :name="item.icon" class="size-4 shrink-0" />
          <span
            v-if="item.status"
            :class="['size-1.5 shrink-0 rounded-full', statusColor(item.status)]"
          />
          <span class="truncate">{{ item.label }}</span>
          <span v-if="item.readOnly" class="ml-auto shrink-0 text-xs opacity-50">{{ t("settings.readOnly") }}</span>
        </NuxtLink>
      </div>

      <div class="pt-2">
        <Usage />
      </div>
    </div>
  </div>
</template>
