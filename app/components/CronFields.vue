<script setup lang="ts">
const props = defineProps<{ modelValue?: string }>();
const emit = defineEmits<{
  "update:modelValue": [value: string];
  "update:valid": [value: boolean];
}>();

const { t } = useI18n();

const FIELD_KEYS = [
  "syncCronMinute",
  "syncCronHour",
  "syncCronDay",
  "syncCronMonth",
  "syncCronWeekday",
] as const;

const fields = ref(splitCron(props.modelValue));
const labels = computed(() => FIELD_KEYS.map(key => t(`settings.${key}`)));
const issues = computed(() => fields.value.map((value, index) => cronFieldIssue(value, index)));
const valid = computed(() => issues.value.every(issue => issue === null));

function issueText(issue: CronFieldIssue, index: number) {
  const label = labels.value[index];
  if (issue === "empty") return t("settings.syncCronErrEmpty", { label });
  if (issue === "range") {
    const range = CRON_FIELD_RANGES[index];
    return t("settings.syncCronErrRange", { label, min: range.min, max: range.max });
  }
  if (issue === "order") return t("settings.syncCronErrOrder", { label });
  if (issue === "step") return t("settings.syncCronErrStep", { label });
  return t("settings.syncCronErrSyntax", { label });
}

const messages = computed(() => issues.value.flatMap((issue, index) => issue ? [issueText(issue, index)] : []));
const description = computed(() => describeCron(fields.value, t as unknown as Parameters<typeof describeCron>[1]));

let emitted = joinCron(fields.value);

watch(fields, () => {
  emitted = joinCron(fields.value);
  emit("update:modelValue", emitted);
  emit("update:valid", valid.value);
}, { deep: true });

watch(() => props.modelValue, (value) => {
  if ((value ?? "") === emitted) return;
  fields.value = splitCron(value);
});

onMounted(() => {
  const value = joinCron(fields.value);
  if ((props.modelValue ?? "") !== value) {
    emitted = value;
    emit("update:modelValue", value);
  }
  emit("update:valid", valid.value);
});
</script>

<template>
  <div class="min-w-0">
    <div class="grid min-w-0 grid-cols-5 gap-1.5 sm:gap-2">
      <div v-for="(field, index) in fields" :key="index" class="min-w-0">
        <span class="mb-1 block truncate text-center text-xs text-muted">{{ labels[index] }}</span>
        <UInput
          v-model="fields[index]"
          :color="issues[index] ? 'error' : undefined"
          :highlight="!!issues[index]"
          :aria-label="labels[index]"
          autocomplete="off"
          spellcheck="false"
          class="w-full min-w-0"
          :ui="{ base: 'px-1 text-center' }"
        />
      </div>
    </div>
    <ul v-if="messages.length" role="alert" class="mt-1 space-y-0.5 text-xs text-error">
      <li v-for="message in messages" :key="message">{{ message }}</li>
    </ul>
    <p v-if="description" data-testid="cron-description" class="mt-1 text-xs text-muted">{{ description }}</p>
  </div>
</template>
