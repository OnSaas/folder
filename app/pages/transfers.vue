<script setup lang="ts">
import { SYNC_PAGE } from "~~/shared/utils/sync-routes";

await navigateTo(SYNC_PAGE, { replace: true });
</script>

<template>
  <span class="sr-only">{{ $t("operations.sync") }}</span>
</template>
