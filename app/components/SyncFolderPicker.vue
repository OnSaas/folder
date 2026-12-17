<script setup lang="ts">
import { isFolderDescendant, MAX_SYNC_FOLDERS } from "~~/shared/utils/sync-scope";
import { syncFolderLabel, targetChildPrefix } from "~/utils/sync-form";

const props = defineProps<{
  storageId: string;
  sourcePrefix?: string;
  initialPath?: string;
  mode?: "source" | "target";
}>();
const selected = defineModel<string[]>({ default: () => [] });
const emit = defineEmits<{ choose: [path: string] }>();
const { t } = useI18n();
const path = ref("");
const folders = ref<string[]>([]);
const nextCursor = ref<string>();
const loading = ref(false);
const problem = ref("");
let request: AbortController | undefined;

const parent = computed(() => path.value.split("/").slice(0, -1).join("/"));
const base = computed(() => (props.sourcePrefix ?? "").replace(/^\/+|\/+$/g, ""));
const newFolder = ref(false);
const childName = ref("");
const childPrefix = computed(() => targetChildPrefix(path.value, childName.value));
const currentLabel = computed(() => syncFolderLabel(path.value, t("operations.folderRoot")));

function addChild() {
  if (childPrefix.value) emit("choose", childPrefix.value);
}

async function load(folder: string, cursor?: string) {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  path.value = folder;
  if (!cursor) {
    newFolder.value = false;
    childName.value = "";
    folders.value = [];
    nextCursor.value = undefined;
  }
  loading.value = true;
  problem.value = "";
  try {
    const page = await $fetch("/api/sync/source-folders", {
      query: { storage: props.storageId, path: folder, cursor },
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    folders.value = [...new Set([...folders.value, ...page.folders])];
    nextCursor.value = page.cursor;
  } catch (error: unknown) {
    if (controller.signal.aborted) return;
    const status = (error as { statusCode?: number }).statusCode;
    problem.value = status === 404 ? "folderMissing" : "folderLoadError";
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}

function canSelect(folder: string) {
  if (selected.value.includes(folder)) return true;
  return selected.value.length < MAX_SYNC_FOLDERS &&
    !selected.value.some(item => isFolderDescendant(folder, item) || isFolderDescendant(item, folder));
}

function toggle(folder: string) {
  if (selected.value.includes(folder)) selected.value = selected.value.filter(item => item !== folder);
  else if (canSelect(folder)) selected.value = [...selected.value, folder];
}

watch(() => [props.storageId, base.value, props.initialPath], () => {
  void load(props.mode ? (props.initialPath ?? "").replace(/^\/+|\/+$/g, "") : base.value);
}, { immediate: true });
onBeforeUnmount(() => request?.abort());
</script>

<template>
  <div class="min-w-0 space-y-2">
    <div class="flex min-w-0 items-center gap-2">
      <UButton v-if="path !== base" icon="lucide:arrow-up" color="neutral" variant="ghost" size="xs" type="button"
        :aria-label="t('operations.folderUp')" @click="load(parent)" />
      <span class="min-w-0 truncate text-sm font-medium" :title="currentLabel">
        {{ currentLabel }}
      </span>
      <InfoHint v-if="!mode" :label="t('operations.syncScope')">{{ t("operations.scopeHint") }}</InfoHint>
    </div>

    <div class="max-h-36 overflow-y-auto rounded-md border border-default" :aria-busy="loading">
      <ul v-if="folders.length" class="divide-y divide-default">
        <li v-for="folder in folders" :key="folder" class="flex min-w-0 items-center gap-2 px-2">
          <UCheckbox v-if="!mode" :model-value="selected.includes(folder)" :disabled="!canSelect(folder)"
            :aria-label="t('operations.selectFolder', { path: folder })" @update:model-value="toggle(folder)" />
          <UButton icon="lucide:folder" color="neutral" variant="ghost" type="button"
            class="min-w-0 flex-1 justify-start" :title="folder" @click="load(folder)">
            <span class="truncate">{{ folder.split('/').pop() }}</span>
            <UIcon name="lucide:chevron-right" class="ml-auto size-4 shrink-0 text-muted" />
          </UButton>
        </li>
      </ul>
      <p v-if="problem" role="alert" class="px-2 py-2 text-sm text-error">
        {{ t(`operations.${problem}`, { path: currentLabel }) }}
      </p>
      <p v-else-if="loading" role="status" class="px-2 py-2 text-sm text-muted">{{ t('operations.folderLoading') }}</p>
      <p v-else-if="!folders.length && !nextCursor" class="px-2 py-2 text-sm text-muted">{{ t('operations.noFolders') }}</p>
      <UButton v-if="!loading && (problem || nextCursor)" color="neutral" variant="outline" type="button"
        size="sm" class="m-1.5" @click="load(path, nextCursor)">
        {{ t(problem ? 'operations.retry' : 'operations.moreFolders') }}
      </UButton>
    </div>

    <div v-if="mode" class="flex flex-wrap gap-2">
      <UButton v-if="!newFolder" type="button" color="primary" variant="solid" size="sm" :disabled="!!path && (loading || !!problem)" @click="emit('choose', path)">
        {{ t('operations.useFolder') }}
      </UButton>
      <UButton v-if="mode === 'target'" type="button" size="sm" color="neutral" variant="outline"
        :disabled="loading" :aria-expanded="newFolder" @click="newFolder = !newFolder">
        {{ t(newFolder ? 'common.cancel' : 'folder.newFolder') }}
      </UButton>
      <UButton v-if="path" type="button" size="sm" color="neutral" variant="outline" @click="load('')">
        {{ t('operations.folderRoot') }}
      </UButton>
    </div>
    <form v-if="newFolder" class="grid gap-2" @submit.prevent="addChild">
      <UFormField :label="t('operations.newTargetFolderName')"
        :error="childName && !childPrefix ? t('operations.invalidTargetFolderName') : undefined">
        <UInput v-model="childName" class="w-full" maxlength="1024" :title="t('operations.newTargetFolderHint')" />
      </UFormField>
      <UButton type="submit" size="sm" color="primary" variant="solid" class="justify-self-start" :disabled="!childPrefix">
        {{ t('operations.useFolder') }}
      </UButton>
    </form>

    <div v-if="!mode && selected.length" class="space-y-1">
      <p class="text-xs font-medium text-muted">{{ t('operations.folderCount', selected.length) }}</p>
      <ul class="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
        <li v-for="folder in selected" :key="folder" class="max-w-full">
          <UButton icon="lucide:x" trailing color="neutral" variant="soft" type="button" size="xs" class="max-w-full max-sm:min-h-11 max-sm:min-w-0 max-sm:overflow-hidden"
            :title="folder" :aria-label="t('operations.removeFolder', { path: folder })" @click="toggle(folder)">
            <span class="truncate">/{{ folder }}</span>
          </UButton>
        </li>
      </ul>
    </div>
  </div>
</template>
