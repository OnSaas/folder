<script setup lang="ts">
const props = defineProps<{
  targetId: string;
  targetLabel?: string;
}>();
const emit = defineEmits(["dropped"]);
const { dragging, clear } = useDragDrop();
const { t } = useI18n();
const toast = useAppToast();
const moving = ref(false);
const over = ref(false);

const canDrop = computed(() => dragging.value.length > 0 && Boolean(props.targetId));

const drop = async () => {
  if (!canDrop.value || moving.value) return;
  const ids = [...dragging.value];
  over.value = false;
  clear();
  if (ids.includes(props.targetId)) return;
  moving.value = true;
  const parentId = props.targetId;
  try {
    for (const id of ids) {
      await $fetch(`/api/files/move`, {
        method: "POST",
        body: { file: { id }, parentId },
      });
    }
    toast.add({ title: t("mount.moved"), color: "success" });
  } catch (error) {
    toast.add({ title: actionErrorMessage(error, t("errors.generic"), t("errors.serverBusy")), color: "error" });
  } finally {
    moving.value = false;
    emit("dropped");
  }
};
</script>

<template>
  <div
    :class="[
      'relative h-full min-w-0 transition',
      over && canDrop ? 'ring-2 ring-primary-400' : '',
    ]"
    @dragenter.prevent="canDrop && (over = true)"
    @dragover.prevent="canDrop && (over = true)"
    @dragleave.prevent="over = false"
    @drop.prevent="drop"
  >
    <slot />
    <Icon v-if="moving" name="lucide:loader-circle" class="pointer-events-none absolute right-2 top-2 size-4 animate-spin" role="status" :aria-label="t('common.loading')" />
  </div>
</template>
