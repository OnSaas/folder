<script setup lang="ts">
const props = defineProps<{ folder?: IFile }>();
const { enqueue } = useUploads();
const emit = defineEmits(["success"]);

const { t } = useI18n();
const fileInput = ref(null);
const folderInput = ref(null);

const targetLabel = computed(() => {
  return props.folder?.path ? `/${props.folder.path}` : "/";
});

const targetPath = computed(() => {
  return props.folder?.path || "";
});

const uploadFiles = (event) => {
  const files = event.target.files;
  if (!files?.length) return;
  enqueue([...files], {
    parentId: props.folder?.id ?? "root",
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
    <AppDropdownMenu :items="items">
      <UButton
        color="primary"
        variant="solid"
        icon="lucide:upload"
        :label="t('upload.files')"
        class="h-[50px] w-full justify-center sm:h-8 sm:w-auto [@media(pointer:coarse)]:min-h-[50px]!"
      />
    </AppDropdownMenu>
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
