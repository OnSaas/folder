<script setup lang="ts">
const route = useRoute();
const { folder } = useFolder();
const { enqueue } = useUploads();
const emit = defineEmits(["success"]);

const { t } = useI18n();
const fileInput = ref(null);
const folderInput = ref(null);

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

const pick = (kind: "files" | "folder") => {
  if (kind === "folder") folderInput.value?.click();
  else fileInput.value?.click();
};

const items = computed(() => [[
  {
    label: t("upload.files"),
    icon: "lucide:file-up",
    onSelect: () => pick("files"),
  },
  {
    label: t("upload.folder"),
    icon: "lucide:folder-up",
    onSelect: () => pick("folder"),
  },
]]);
</script>
<template>
  <div class="w-full sm:w-auto">
    <UDropdownMenu :items="items" :content="{ align: 'end' }">
      <UButton
        color="primary"
        variant="solid"
        icon="lucide:upload"
        :label="t('upload.files')"
        class="h-9 w-full justify-center sm:h-8 sm:w-auto max-sm:h-11"
      />
    </UDropdownMenu>
    <input
      ref="fileInput"
      type="file"
      accept="*"
      multiple
      @change="uploadFiles"
      class="hidden"
    />
    <input
      ref="folderInput"
      type="file"
      webkitdirectory
      @change="uploadFiles"
      class="hidden"
    />
  </div>
</template>
