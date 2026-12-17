<script setup lang="ts">
import { systemFileUrl } from "~~/shared/utils/system-file-url";
import { refDebounced } from "@vueuse/core";
const { t } = useI18n();
const open = useState("command-search-open", () => false);
const searchTerm = ref("");
const debouncedTerm = refDebounced(searchTerm, 300);

defineShortcuts({
  meta_k: () => {
    open.value = !open.value;
  },
});
const { data: files, status, error } = await useFetch(
  `/api/files/search`,
  {
    query: {
      q: debouncedTerm,
    },
    key: "command-palette-files",
    transform: (
      data: { id: string; name: string; path: string; type: string }[]
    ) => {
      return (
        data?.map((file) => ({
          id: file.id,
          label: getFolderPath(file.path) + "/",
          suffix: file.name,
          icon: fileIcon(file.type),
          to: systemFileUrl(file.path),
          onSelect: () => { open.value = false; },
        })) || []
      );
    },
    lazy: true,
  }
);

const groups = computed(() => [
  {
    id: "Files",
    label: searchTerm.value
      ? t("search.matching", { q: searchTerm.value })
      : t("search.files"),
    items: searchTerm.value === debouncedTerm.value ? files.value || [] : [],
  },
]);
</script>

<template>
  <AppPopover
    v-model:open="open"
    :content="{ align: 'center' }"
    :ui="{
      content: 'w-[min(36rem,calc(100vw-2rem))] max-w-full overflow-hidden',
    }"
  >
    <UButton
      :label="$t('header.search')"
      icon="lucide:search"
      color="neutral"
      variant="outline"
      class="h-9 w-full min-w-0 cursor-text justify-start font-normal text-muted max-sm:min-h-11"
      :aria-label="$t('header.search')"
    >
      <template #trailing>
        <UKbd class="ml-auto hidden sm:inline-flex">Ctrl K</UKbd>
      </template>
    </UButton>
    <template #content>
      <p v-if="error" role="alert" class="px-3 py-2 text-sm text-error">{{ actionErrorMessage(error, t("errors.generic"), t("errors.serverBusy")) }}</p>
      <UCommandPalette
        :placeholder="$t('search.placeholder')"
        v-model:search-term="searchTerm"
        :loading="status === 'pending'"
        :groups="groups"
        class="min-h-0 flex-1 [&_[role=option]]:min-w-0"
      >
        <template #empty="{ searchTerm: query }">
          <span class="wrap-anywhere">{{ query ? $t("search.noMatch", { q: query }) : $t("search.noData") }}</span>
        </template>
      </UCommandPalette>
    </template>
  </AppPopover>
</template>
