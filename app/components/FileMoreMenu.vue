<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";

defineProps<{ items: DropdownMenuItem[][]; busy?: boolean; disabled?: boolean }>();
const open = useActiveMenu(useId());
</script>

<template>
  <AppDropdownMenu
    v-model:open="open"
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
      class="ml-auto size-11 shrink-0 justify-center sm:size-8"
      @click.stop
      @mousedown.stop
      @dblclick.stop
      @keydown.enter.stop
    />
  </AppDropdownMenu>
</template>
