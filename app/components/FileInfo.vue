<script setup lang="ts">
const props = defineProps<{ file: IFile; kind: string }>();
const { t, locale } = useI18n();

function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat(locale.value, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

const rows = computed(() => [
  { icon: "lucide:hard-drive", label: t("file.size"), value: formatBytes(props.file.size ?? 0) },
  { icon: "lucide:shapes", label: t("file.type"), value: t(`kinds.${props.kind === "powerpoint" ? "powerpoint" : fileKindKey(props.kind)}`) },
  { icon: "lucide:folder-tree", label: t("file.path"), value: props.file.path },
  { icon: "lucide:calendar-plus", label: t("file.addedOn"), value: dateLabel(props.file.createdAt) },
  { icon: "lucide:calendar-clock", label: t("file.modifiedOn"), value: dateLabel(props.file.updatedAt) },
]);
</script>

<template>
  <dl class="divide-y divide-default">
    <div v-for="row in rows" :key="row.label" class="flex min-w-0 items-start gap-2.5 py-3">
      <dt class="flex shrink-0 items-center gap-2 text-xs leading-5 text-muted">
        <Icon :name="row.icon" class="size-4 shrink-0" />
        {{ row.label }}
      </dt>
      <dd class="ml-auto min-w-0 text-right text-sm leading-5 text-toned [overflow-wrap:anywhere]">{{ row.value }}</dd>
    </div>
  </dl>
</template>
