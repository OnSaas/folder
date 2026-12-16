<script setup lang="ts">
const props = defineProps<{
  file: IFile;
}>();
const { t, locale } = useI18n();
const rows = computed(() => {
  const items = [
    { icon: "lucide:folder-tree", label: t("file.path"), value: props.file?.path || "" },
    { icon: "lucide:hard-drive", label: t("file.size"), value: formatBytes(props.file?.size ?? 0) },
    { icon: "lucide:shapes", label: t("file.type"), value: t(`kinds.${fileKindKey(props.file?.type || "")}`) },
    { icon: "lucide:calendar-plus", label: t("file.addedOn"), value: formatRelative(props.file?.createdAt, t, locale.value) },
  ];
  if (props.file?.updatedAt && props.file.updatedAt !== props.file.createdAt) {
    items.push({
      icon: "lucide:calendar-clock",
      label: t("file.modifiedOn"),
      value: formatRelative(props.file.updatedAt, t, locale.value),
    });
  }
  return items.filter((item) => item.value);
});
</script>
<template>
  <ul class="flex flex-col">
    <li v-for="row in rows" :key="row.label" class="flex h-11 min-w-0 items-center gap-3 px-4">
      <Icon :name="row.icon" class="size-4 shrink-0 text-muted" />
      <span class="w-14 shrink-0 text-xs text-muted">{{ row.label }}</span>
      <span class="min-w-0 flex-1 truncate text-sm" :title="row.value">{{ row.value }}</span>
    </li>
  </ul>
</template>
