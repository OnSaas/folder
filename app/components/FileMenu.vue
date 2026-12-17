<script setup>
const props = defineProps(["file"]);
const emit = defineEmits(["delete"]);
const fileRef = computed(() => props.file);
const { items, busy, blocked, crossOpen, crossAction } = useFileActionsMenu(fileRef);
const open = useActiveMenu(useId());
</script>
<template>
  <div class="block h-full w-full min-w-0">
  <AppContextMenu
    v-model:open="open"
    :items="items"
    size="xl"
    :ui="{
      content: 'z-50 w-64',
      itemLabel: 'text-sm font-light',
      itemLeadingIcon: '*:stroke-[1px]',
      itemTrailingIcon: '*:stroke-[1px]',
      itemTrailingKbdsSize: 'sm',
    }"
  >
    <slot :items="items" :busy="busy" :blocked="blocked" />
  </AppContextMenu>
  <CrossStorageDialog
    v-if="crossOpen"
    v-model:open="crossOpen"
    :source="'primary'"
    :action="crossAction"
    :path="file.path"
    @changed="crossAction === 'move' && emit('delete')"
  />
  </div>
</template>
