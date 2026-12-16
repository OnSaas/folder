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
      <div class="flex flex-row max-sm:h-dvh max-sm:flex-col">
        <div class="flex h-full w-full items-center justify-center max-sm:min-h-0 max-sm:flex-1">
          <Transition name="fade" mode="out-in">
            <div
              v-if="file"
              :key="opened"
              :class="[
                'relative w-full h-full',
                file?.type === 'folder' && 'size-96 max-sm:size-48',
              ]"
            >
              <Thumbnail v-if="file" :file="file!" layout="col" />
            </div>
          </Transition>
        </div>
        <div
          class="min-w-96 w-96 border-l border-neutral-200/70 h-screen bg-neutral-100 flex flex-col max-sm:h-auto max-sm:max-h-[45dvh] max-sm:w-full max-sm:min-w-0 max-sm:shrink-0 max-sm:border-l-0 max-sm:border-t"
        >
          <div
            class="h-16 min-h-16 border-b border-neutral-200/70 bg-white w-full flex justify-between items-center px-4 max-sm:h-auto max-sm:min-h-[calc(4rem_+_env(safe-area-inset-top))] max-sm:gap-2 max-sm:pt-[env(safe-area-inset-top)]"
          >
            <h4 class="max-sm:min-w-0 max-sm:flex-1 max-sm:truncate">{{ file?.name }}</h4>
            <UButton icon="lucide:x" class="max-sm:shrink-0 max-sm:min-h-11 max-sm:min-w-11" @click="open = false" />
          </div>
          <div class="grow w-full overflow-auto max-sm:min-h-0">
            <FileInfo v-if="file" :file="file" />
          </div>
          <div
            class="h-16 min-h-16 border-t border-neutral-200/70 bg-white w-full flex justify-start items-center px-4 max-sm:h-auto max-sm:min-h-[calc(4rem_+_env(safe-area-inset-bottom))] max-sm:pb-[env(safe-area-inset-bottom)]"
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
