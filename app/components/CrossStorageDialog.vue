<script setup lang="ts">
const open = defineModel<boolean>("open", { required: true });
const props = defineProps<{
  action: "copy" | "move";
  path: string;
  source: string;
}>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const toast = useToast();
const { data: storages } = await useFetch("/api/storages");
const targets = computed(() => selectableStorageTargets(storages.value || [], props.source)
  .map(item => ({
    label: item.type && item.type !== "r2" ? `${displayName(item.name)} · ${item.type}` : displayName(item.name),
    value: item.id,
  })));
const target = ref("");
const path = ref("");
const busy = ref(false);

watch(open, (value) => {
  if (!value) return;
  target.value = "";
  path.value = props.path.split("/").pop() || "";
}, { immediate: true });

async function submit() {
  busy.value = true;
  try {
    const result = await $fetch("/api/transfer", {
      method: "POST",
      body: {
        action: props.action, fromPath: props.path, fromStorageId: props.source,
        toStorageId: target.value, toPath: path.value,
      },
    });
    open.value = false;
    toast.add(result.warning ? { title: result.warning, color: "warning" } : {
      title: t(props.action === "move" ? "operations.moveAcrossDone" : "operations.copyAcrossDone"),
      color: "success",
    });
    emit("changed");
  } catch (error: any) {
    toast.add({ title: error?.data?.message || t("errors.generic"), color: "error" });
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UModal v-model:open="open" :title="t(action === 'move' ? 'operations.moveAcross' : 'operations.copyAcross')">
    <template #body>
      <form id="cross-storage-form" class="grid gap-3" @submit.prevent="submit">
        <UFormField :label="t('settings.syncTarget')">
          <USelect v-model="target" :items="targets" class="w-full" :placeholder="t('operations.chooseTarget')" />
          <p v-if="!targets.length" class="mt-1 text-xs text-muted">{{ t("operations.noWritableTarget") }}</p>
        </UFormField>
        <UFormField :label="t('operations.examplePath')">
          <UInput v-model="path" class="w-full" required />
        </UFormField>
      </form>
    </template>
    <template #footer>
      <UButton color="neutral" variant="ghost" type="button" @click="open = false">{{ t("common.cancel") }}</UButton>
      <UButton type="submit" form="cross-storage-form" color="primary" variant="solid" :disabled="!target || !path.trim()" :loading="busy">
        {{ t(action === "move" ? "move.action" : "common.copy") }}
      </UButton>
    </template>
  </UModal>
</template>
