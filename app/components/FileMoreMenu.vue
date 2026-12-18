<script setup lang="ts">
import type { FileMenuItem } from "~/utils/file-menu";

defineProps<{ items: FileMenuItem[][]; busy?: boolean; disabled?: boolean }>();
const open = useActiveMenu(useId());
</script>

<template>
  <AppContextMenu
    v-model:open="open"
    dropdown
    :disabled="disabled || busy"
    :items="items"
  >
    <UButton
      icon="lucide:ellipsis"
      size="sm"
      color="neutral"
      variant="ghost"
      :loading="busy"
      :disabled="disabled"
      data-file-menu
      :aria-label="$t('file.more')"
      class="ml-auto size-11 shrink-0 justify-center sm:size-8 [@media(pointer:coarse)]:size-11"
      @click.stop
      @mousedown.stop
      @dblclick.stop
      @keydown.enter.stop
    />
  </AppContextMenu>
</template>
