<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";

defineProps<{ items: DropdownMenuItem[][] }>();
const open = useActiveMenu(useId());
const menuPosition = useFileMenuPosition();
</script>

<template>
  <UDropdownMenu
    v-model:open="open"
    :items="items"
    :content="{ ...menuPosition, align: 'end' }"
    :ui="{ content: 'z-50 max-h-(--reka-popper-available-height) max-w-(--reka-popper-available-width)' }"
  >
    <UButton
      icon="lucide:ellipsis"
      size="sm"
      color="neutral"
      variant="ghost"
      data-file-menu
      :aria-label="$t('file.more')"
      class="ml-auto size-11 shrink-0 justify-center sm:size-8"
      @click.stop
      @mousedown.stop
      @dblclick.stop
      @keydown.enter.stop
    />
  </UDropdownMenu>
</template>
