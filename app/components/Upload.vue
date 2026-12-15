<script setup>
const route = useRoute();
const { folder } = useFolder();
const { enqueue } = useUploads();
const type = ref("files");
const emit = defineEmits(["success"]);

const targetLabel = computed(() => {
  return folder.value?.path ? `/${folder.value.path}` : "/";
});

const targetPath = computed(() => {
  return folder.value?.path || "";
});

const uploadFiles = (event) => {
  const files = event.target.files;
  if (!files?.length) return;
  enqueue([...files], {
    parentId: String(route.params.id || "root"),
    targetPath: targetPath.value,
    targetLabel: targetLabel.value,
    onDone: () => emit("success"),
  });
  event.target.value = "";
};
</script>
<template>
  <div>
    <UButtonGroup>
      <UButton
        color="neutral"
        variant="outline"
        :icon="type === 'files' ? 'lucide:file-up' : 'lucide:folder-up'"
        :aria-label="type === 'folder' ? $t('upload.files') : $t('upload.folder')"
        @click="type = type === 'folder' ? 'files' : 'folder'"
      />
      <UButton
        color="primary"
        variant="solid"
        icon="lucide:upload"
        :label="type === 'folder' ? $t('upload.folder') : $t('upload.files')"
        @click="$refs.fileInput.click()"
      />
      <input
        ref="fileInput"
        type="file"
        :accept="type === 'files' && '*'"
        :webkitdirectory="type === 'folder'"
        :multiple="type === 'files'"
        @change="uploadFiles"
        class="hidden"
      />
    </UButtonGroup>
  </div>
</template>
