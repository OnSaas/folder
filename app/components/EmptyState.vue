<script setup lang="ts">
defineProps<{ icon: string; text: string }>();
</script>

<template>
  <div class="flex min-h-36 flex-col items-center justify-center gap-2 px-4 py-10 text-muted">
    <Icon :name="icon" class="size-8" aria-hidden="true" />
    <p class="text-center text-sm">{{ text }}</p>
  </div>
</template>
