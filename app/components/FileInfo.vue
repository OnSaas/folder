<script setup lang="ts">
defineProps<{
  file: IFile;
}>();
</script>
<template>
  <div class="flex flex-col items-start justify-start gap-4 h-full p-6">
    <div>
      <div class="text-xs font-medium text-muted">
        {{ $t("file.path") }}
      </div>
      <div class="text-sm break-all text-default">
        {{ file?.path }}
      </div>
    </div>
    <div>
      <div class="text-xs font-medium text-muted">
        {{ $t("file.size") }}
      </div>
      <div class="text-sm break-all text-default">
        {{ formatBytes(file?.size ?? 0) }}
      </div>
    </div>
    <div>
      <div class="text-xs font-medium text-muted">
        {{ $t("file.type") }}
      </div>
      <div class="text-sm break-all text-default">{{ file?.type }}</div>
    </div>
    <div>
      <div class="text-xs font-medium text-muted">
        {{ $t("file.contentType") }}
      </div>
      <div class="text-sm break-all text-default">
        {{ file?.contentType }}
      </div>
    </div>
    <div>
      <div class="text-xs font-medium text-muted">
        {{ $t("file.visibility") }}
      </div>
      <div class="text-sm break-all text-default">
        {{ file?.visibility }}
      </div>
    </div>
    <div>
      <div class="text-xs font-medium text-muted">
        {{ $t("file.addedOn") }}
      </div>
      <div class="text-sm break-all text-default">
        {{ file?.createdAt }}
      </div>
    </div>
    <div v-if="file?.updatedAt !== file?.createdAt">
      <div class="text-xs font-medium text-muted">
        {{ $t("file.modifiedOn") }}
      </div>
      <div class="text-sm break-all text-default">
        {{ file?.updatedAt }}
      </div>
    </div>
  </div>
</template>
