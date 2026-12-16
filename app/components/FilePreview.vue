<script setup lang="ts">
const props = defineProps<{
  files: IFile[];
}>();
const { opened, open, limit, prevPage, nextPage } = usePreview();
const file = computed(() => props.files[opened.value]);
watch(opened, () => {
  limit.value = props.files.length;
});
</script>
<template>
  <UModal v-if="opened >= 0" v-model:open="open" fullscreen>
    <template #content>
      <div class="flex h-dvh flex-col md:flex-row">
        <div class="flex min-h-0 w-full flex-1 items-center justify-center">
          <Transition name="fade" mode="out-in">
            <div
              v-if="file"
              :key="opened"
              :class="[
                'relative w-full h-full',
                file?.type === 'folder' && 'size-96',
              ]"
            >
              <Thumbnail v-if="file" :file="file!" layout="col" />
            </div>
          </Transition>
        </div>
        <div
          class="flex max-h-[46%] w-full shrink-0 flex-col border-t border-default bg-muted md:h-dvh md:max-h-none md:w-96 md:border-t-0 md:border-l"
        >
          <div
            class="flex h-14 min-h-14 w-full items-center justify-between gap-2 border-b border-default bg-elevated px-4"
          >
            <h4 class="min-w-0 truncate text-sm font-medium">{{ file?.name }}</h4>
            <UButton icon="lucide:x" color="neutral" variant="ghost" :aria-label="$t('common.close')" @click="open = false" />
          </div>
          <div class="w-full grow overflow-auto bg-elevated">
            <FileInfo v-if="file" :file="file" />
          </div>
          <div
            class="flex h-14 min-h-14 w-full items-center justify-start border-t border-default bg-elevated px-4"
          >
            <UButton
              v-if="opened > 0"
              @click="prevPage"
              icon="lucide:chevron-left"
            />
            <span class="grow text-center text-sm"
              >{{ opened + 1 }} / {{ limit }}</span
            >
            <UButton
              v-if="opened < limit - 1"
              @click="nextPage"
              icon="lucide:chevron-right"
              class="ml-auto"
            />
          </div>
        </div>
      </div>
    </template>
  </UModal>
</template>
<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
