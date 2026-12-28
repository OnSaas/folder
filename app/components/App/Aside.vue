<script setup lang="ts">
import { buildAsideGroups, isAsideItemActive, selectAsideMounts } from "~/utils/aside";
import { useLocalStorage } from "@vueuse/core";
import { systemFileUrl } from "~~/shared/utils/system-file-url";
import type { MountItem } from "~/composables/useMountFiles";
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

const collapsed = useLocalStorage<Record<string, boolean>>("folder-aside-groups", {});
const groupLabels = computed(() => ({
  storage: t("settings.storages"),
  library: t("navigation.operationsGroup"),
  system: t("navigation.systemGroup"),
  folders: t("navigation.foldersGroup"),
}));
const files = useState<IFile[]>("files", () => []);
const locations = useState<Record<string, IFile>>("file-location-cache", () => ({}));
const systemParts = computed(() => {
  const file = locations.value[route.path];
  if (!file) return [];
  const parts = file.path.split("/");
  return file.type === "folder" ? parts : parts.slice(0, -1);
});
const mountCache = useState<Record<string, { items: MountItem[] }>>("mount-list-cache", () => ({}));
const mountTree = computed(() => {
  if (!route.path.startsWith("/mount/")) return;
  const [mount, ...parts] = mountSegments(route.params);
  if (!mount) return;
  const items = mountCache.value[JSON.stringify([mount, parts.join("/")])]?.items ?? [];
  const root = `/mount/${mount}/`;
  const folders = [
    ...parts.map((name, depth) => ({
      label: displayName(name),
      to: mountFolderUrl(mount, parts.slice(0, depth + 1)),
      depth,
      count: undefined,
    })),
    ...items.filter(item => item.type === "folder").map(item => ({
      label: displayName(item.name), to: mountFolderUrl(mount, item.path.split("/")),
      depth: parts.length, count: undefined,
    })),
  ];
  return { root, folders };
});
const systemFolders = computed(() => {
  if (route.path !== "/" && !systemParts.value.length) return [];
  const current = systemParts.value.join("/");
  const visible = files.value.filter(file => file.type === "folder" && !file.deletedAt
    && file.path.split("/").slice(0, -1).join("/") === current);
  return [
    ...systemParts.value.map((name, depth) => {
      const to = systemFileUrl(systemParts.value.slice(0, depth + 1).join("/"));
      return { label: displayName(name), to, depth, count: locations.value[to]?.count };
    }),
    ...visible.map(file => ({
      label: displayName(file.name), to: systemFileUrl(file.path),
      depth: systemParts.value.length, count: file.count,
    })),
  ];
});

const folderTrees = computed(() => ({
  "/": systemFolders.value,
  ...(mountTree.value ? { [mountTree.value.root]: mountTree.value.folders } : {}),
}) as Record<string, typeof systemFolders.value | undefined>);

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
    <nav class="flex flex-1 flex-col gap-6">
      <div v-for="group in groups" :key="group.key" class="flex shrink-0 flex-col">
        <button
          v-if="group.key !== 'places'"
          type="button"
          :aria-expanded="!collapsed[group.key]"
          :aria-controls="`aside-group-${group.key}`"
          class="flex min-h-10 items-center gap-2 px-3 text-left text-xs font-semibold text-muted"
          @click="collapsed[group.key] = !collapsed[group.key]"
        >
          <span class="flex-1">{{ groupLabels[group.key] }}</span>
          <span v-if="group.key === 'storage'" class="tabular-nums">{{ group.items.length }}</span>
          <Icon :name="collapsed[group.key] ? 'lucide:chevron-right' : 'lucide:chevron-down'" class="size-4" />
        </button>
        <div
          v-show="group.key === 'places' || !collapsed[group.key]"
          :id="`aside-group-${group.key}`"
          :class="group.key === 'storage' ? 'ml-4 border-l border-default pl-2' : ''"
        >
          <template v-for="item in group.items" :key="item.to">
            <NuxtLink
              :to="item.to"
              :aria-current="isActive(item.to) ? (group.key === 'storage' && route.path.replace(/\/$/, '') !== item.to.replace(/\/$/, '') ? 'location' : 'page') : undefined"
              class="folder-aside-link" :title="item.label"
            >
              <Icon :name="item.icon" class="size-4 shrink-0" />
              <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
              <span v-if="item.status" :class="['size-1.5 shrink-0 rounded-full', statusColor(item.status)]" aria-hidden="true" />
              <span v-if="item.readOnly" class="shrink-0 text-xs text-muted">{{ item.readOnlyLabel }}</span>
            </NuxtLink>
            <div v-if="folderTrees[item.to]?.length" class="ml-4 border-l border-default pl-2">
              <button
                v-if="item.to === '/'" type="button" class="flex min-h-10 w-full items-center gap-2 px-3 text-left text-xs font-semibold text-muted"
                :aria-expanded="!collapsed.folders" aria-controls="aside-folders"
                @click="collapsed.folders = !collapsed.folders"
              >
                <span class="flex-1">{{ groupLabels.folders }}</span>
                <Icon :name="collapsed.folders ? 'lucide:chevron-right' : 'lucide:chevron-down'" class="size-4" />
              </button>
              <div v-show="item.to !== '/' || !collapsed.folders" :id="item.to === '/' ? 'aside-folders' : undefined">
                <NuxtLink
                  v-for="folder in folderTrees[item.to]" :key="folder.to" :to="folder.to"
                  :aria-current="route.path === folder.to ? 'page' : undefined"
                  class="folder-aside-link" :title="folder.label"
                  :style="{ marginInlineStart: `${Math.min(folder.depth, 4) * 0.5}rem` }"
                >
                  <Icon name="lucide:folder" class="size-4 shrink-0" />
                  <span class="min-w-0 flex-1 truncate">{{ folder.label }}</span>
                  <span v-if="Number.isFinite(folder.count)" class="text-xs text-muted tabular-nums">{{ folder.count }}</span>
                </NuxtLink>
              </div>
            </div>
          </template>
        </div>
      </div>
    </nav>

    <div class="mt-3 shrink-0 border-t border-default pt-3">
      <Usage />
    </div>
  </div>
</template>
