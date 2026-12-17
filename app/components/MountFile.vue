<script setup lang="ts">
import type { FileMenuItem } from "~/utils/file-menu";
import { FILE_LIST_GRID } from "~/utils/file-list";

const { t, locale } = useI18n();
const { ask } = useConfirm();
const props = withDefaults(defineProps<{
  item: any;
  mountPath: string;
  readonly?: boolean;
  dir?: "row" | "col";
  selected?: boolean;
  multiSelect?: boolean;
}>(), { dir: "row", selected: false, multiSelect: false });
const emit = defineEmits(["open", "select", "changed"]);

const toast = useAppToast();
const menuOpen = useActiveMenu(useId());

const renameOpen = ref(false);
const moveOpen = ref(false);
const copyOpen = ref(false);
const newName = ref("");
const targetPath = ref("");
const busy = ref(false);

const crossOpen = ref(false);
const crossAction = ref<"copy" | "move">("copy");
const { data: storages } = await useFetch("/api/storages");
const mountStorage = computed(() => storages.value?.find(storage => storage.mountPath === props.mountPath));
const sizeLabel = computed(() =>
  folderSizeText(props.item, formatBytes, (count) => t("file.itemCount", { count }))
);
const typeLabel = computed(() => t(`kinds.${fileKindKey(props.item.type)}`));
const kindIcon = computed(() => {
  const icons = fileIcons as Record<string, string>;
  return icons[fileKindKey(props.item.type)] || icons.default;
});
const when = computed(() => formatRelative(props.item.updatedAt, t, locale.value));
const menuItems = computed<FileMenuItem[][]>(() => {
  const folder = props.item.type === "folder";
  return [
    [
      {
        quick: true,
        label: t("file.open"),
        icon: folder ? "lucide:folder-open" : "lucide:eye",
        onSelect: () => emit("open", props.item),
      },
      ...(!props.readonly ? [{
        quick: true,
        label: t("mount.rename"),
        icon: "lucide:pencil",
        onSelect: () => {
          newName.value = props.item.name;
          renameOpen.value = true;
        },
      }] : []),
      ...(!folder ? [{
        quick: true,
        label: t("file.download"),
        icon: "lucide:download",
        href: downloadUrl(),
        target: "_blank",
      }] : []),
      ...(!props.readonly ? [{
        quick: true,
        label: t("common.delete"),
        icon: "lucide:trash",
        color: "error",
        onSelect: remove,
      }] : []),
    ],
    [
      {
        label: props.selected ? t("file.deselect") : t("file.select"),
        icon: props.selected ? "lucide:square-check" : "lucide:square",
        onSelect: () => emit("select", props.item),
      },
      ...(!props.readonly ? [{
        label: t("mount.move"),
        icon: "lucide:folder-input",
        onSelect: () => {
          targetPath.value = props.item.path;
          moveOpen.value = true;
        },
      }] : []),
      {
        label: t("mount.copy"),
        icon: "lucide:copy",
        onSelect: () => {
          targetPath.value = props.item.path;
          copyOpen.value = true;
        },
      },
    ],
    [
      syncSubmenuItem(
        t,
        {
          crossCopy: () => { crossAction.value = "copy"; crossOpen.value = true; },
          crossMove: () => { crossAction.value = "move"; crossOpen.value = true; },
          addSync: () => navigateTo({ path: "/sync", query: { create: "1", source: mountStorage.value?.id || "", path: props.item.path } }),
        },
        { hideMoveAcross: !!props.readonly }
      ),
    ],
  ];
});

function onCardClick(event: MouseEvent) {
  const action = resolveFileClick(event.target, { dir: props.dir, multiSelect: props.multiSelect });
  if (action === "select") emit("select", props.item);
  else if (action === "open") emit("open", props.item);
}

function downloadUrl() {
  const params = new URLSearchParams({ path: props.item.path, download: "1" });
  return `/api/mounts/${props.mountPath}/file?${params.toString()}`;
}

async function remove() {
  if (busy.value || !await ask({
    title: t("settings.mountDeleteTitle"),
    description: t("settings.confirmDelete"),
    danger: true,
  }) || busy.value) return;
  busy.value = true;
  try {
    await $fetch(`/api/mounts/${props.mountPath}/delete`, {
      method: "POST",
      body: { path: props.item.path },
    });
    toast.add({ title: t("feedback.mountDeleted"), color: "success" });
    emit("changed");
  } catch (e) {
    toast.add({ title: actionErrorMessage(e, t("errors.generic"), t("errors.serverBusy")), color: "error" });
  } finally {
    busy.value = false;
  }
}

async function submitRename() {
  if (busy.value || !newName.value.trim()) return;
  busy.value = true;
  try {
    await $fetch(`/api/mounts/${props.mountPath}/rename`, {
      method: "POST",
      body: { from: props.item.path, name: newName.value.trim() },
    });
    toast.add({ title: t("mount.renamed"), color: "success" });
    renameOpen.value = false;
    emit("changed");
  } catch (e) {
    toast.add({ title: actionErrorMessage(e, t("errors.generic"), t("errors.serverBusy")), color: "error" });
  } finally {
    busy.value = false;
  }
}

async function submitMove() {
  if (busy.value || !targetPath.value.trim()) return;
  busy.value = true;
  try {
    await $fetch(`/api/mounts/${props.mountPath}/move`, {
      method: "POST",
      body: { from: props.item.path, to: targetPath.value.trim() },
    });
    toast.add({ title: t("mount.moved"), color: "success" });
    moveOpen.value = false;
    emit("changed");
  } catch (e) {
    toast.add({ title: actionErrorMessage(e, t("errors.generic"), t("errors.serverBusy")), color: "error" });
  } finally {
    busy.value = false;
  }
}

async function submitCopy() {
  if (busy.value || !targetPath.value.trim()) return;
  busy.value = true;
  try {
    await $fetch(`/api/mounts/${props.mountPath}/copy`, {
      method: "POST",
      body: { from: props.item.path, to: targetPath.value.trim() },
    });
    toast.add({ title: t("mount.copied"), color: "success" });
    copyOpen.value = false;
    emit("changed");
  } catch (e) {
    toast.add({ title: actionErrorMessage(e, t("errors.generic"), t("errors.serverBusy")), color: "error" });
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AppContextMenu v-model:open="menuOpen" :items="busy ? [] : menuItems">
    <div
      :class="[
        'isolate w-full min-w-0 cursor-pointer',
        dir === 'col'
          ? [
              'relative flex h-full flex-col items-stretch overflow-hidden rounded-lg border bg-elevated',
              selected ? 'border-primary ring-1 ring-primary' : 'border-default hover:border-accented',
            ]
          : [FILE_LIST_GRID, 'min-h-11', selected ? 'bg-primary/10' : 'hover:bg-muted'],
      ]"
      data-file-card
      @click.stop="onCardClick"
    >
      <div :class="dir === 'col' ? 'contents' : 'flex min-w-0 flex-1 items-center gap-2 sm:gap-3'">
        <div
          data-file-upper
          :class="[
            'relative shrink-0 overflow-hidden bg-muted',
            dir === 'col' ? 'h-16 w-full' : 'size-8 rounded-md max-sm:size-11 [@media(pointer:coarse)]:size-11',
          ]"
        >
          <Icon
            :name="item.type === 'folder' ? 'lucide:folder' : 'lucide:file'"
            :class="[
              'pointer-events-none text-(--folder-accent)',
              dir === 'col' ? 'absolute top-1/2 left-1/2 size-6 -translate-x-1/2 -translate-y-1/2' : 'absolute inset-0 m-auto size-6',
            ]"
          />
          <button
            type="button"
            data-file-select
            :aria-label="`${t(dir === 'col' ? 'file.open' : 'file.select')}: ${displayName(item.name)}`"
            :aria-pressed="dir === 'col' ? undefined : selected"
            class="absolute inset-0 z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            @click.stop="onCardClick"
          />
        </div>
        <div data-file-lower :class="['flex min-w-0 items-center gap-2', dir === 'col' ? 'file-grid-caption min-h-11 px-2.5 py-1.5' : 'flex-1']">
          <button
            type="button"
            data-file-name
            class="min-w-0 flex-1 text-left"
            :title="displayName(item.name)"
            :aria-label="dir === 'col' ? `${t(selected ? 'file.deselect' : 'file.select')}: ${displayName(item.name)}` : undefined"
            :aria-pressed="dir === 'col' ? selected : undefined"
            @click.stop="onCardClick"
          >
            <span class="line-clamp-2 wrap-anywhere text-sm font-medium">{{ displayName(item.name) }}</span>
            <span v-if="dir === 'col'" class="block truncate text-xs text-muted tabular-nums">{{ sizeLabel }}</span>
            <span v-else class="block truncate text-xs text-muted tabular-nums @min-[36rem]/content:hidden">{{ sizeLabel }}</span>
          </button>
          <Icon v-if="readonly" name="lucide:lock" class="size-4 shrink-0 text-muted" :aria-label="t('settings.readOnly')" />
          <FileMoreMenu v-if="dir === 'col'" :items="busy ? [] : menuItems" />
        </div>
      </div>
      <template v-if="dir === 'row'">
        <span class="hidden min-w-0 truncate text-xs text-muted tabular-nums @min-[36rem]/content:block">{{ sizeLabel }}</span>
        <span class="hidden min-w-0 truncate text-xs text-muted tabular-nums @min-[36rem]/content:block">{{ when || "—" }}</span>
        <span class="hidden min-w-0 items-center justify-center @min-[36rem]/content:flex" :title="typeLabel">
          <Icon :name="kindIcon" class="size-4" />
        </span>
        <FileMoreMenu :items="busy ? [] : menuItems" />
      </template>
    </div>
  </AppContextMenu>
  <CrossStorageDialog v-if="crossOpen" v-model:open="crossOpen"
    :source='mountStorage?.id || ""' :action="crossAction" :path="item.path" @changed="emit('changed')" />


  <UModal v-model:open="renameOpen" :title="t('mount.rename')">
    <template #body>
      <UInput v-model="newName" :placeholder="t('mount.newName')" class="w-full" />
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="renameOpen = false">{{ t("common.cancel") }}</UButton>
      <UButton color="primary" variant="solid" :loading="busy" @click="submitRename">{{ t("common.update") }}</UButton>
    </template>
  </UModal>

  <UModal v-model:open="moveOpen" :title="t('mount.move')">
    <template #body>
      <UInput v-model="targetPath" :placeholder="t('mount.targetPath')" class="w-full" />
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="moveOpen = false">{{ t("common.cancel") }}</UButton>
      <UButton color="primary" variant="solid" :loading="busy" @click="submitMove">{{ t("move.action") }}</UButton>
    </template>
  </UModal>

  <UModal v-model:open="copyOpen" :title="t('mount.copy')">
    <template #body>
      <UInput v-model="targetPath" :placeholder="t('mount.targetPath')" class="w-full" />
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="copyOpen = false">{{ t("common.cancel") }}</UButton>
      <UButton color="primary" variant="solid" :loading="busy" @click="submitCopy">{{ t("common.copy") }}</UButton>
    </template>
  </UModal>
</template>
