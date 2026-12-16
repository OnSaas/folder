<script setup>
const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const open = ref(false);
const loading = ref(false);
const error = ref("");
const form = ref({
  name: "",
  type: "folder",
});

const { folder } = useFolder();

const items = computed(() => [
  [
    {
      label: t("folder.newFolder"),
      icon: "i-lucide-folder-plus",
      onSelect: () => {
        form.value.type = "folder";
        open.value = true;
      },
      kbds: ["meta", "n"],
    },
    {
      label: t("file.newFile"),
      icon: "i-lucide-file-plus",
      onSelect: () => {
        form.value.type = "file";
        open.value = true;
      },
    },
  ],
]);
const atRoot = computed(() => !route.params.id || route.params.id === "root");
const issueText = (issue) => {
  if (issue === "empty") return t("create.nameRequired");
  if (issue === "slash") return t("create.noSlash");
  if (issue === "extension") return t("create.needExtension");
  if (issue === "reserved") return t("create.reserved");
  return "";
};
const touched = ref(false);
watch(
  () => [form.value.name, form.value.type],
  () => {
    if (!touched.value) return;
    error.value = issueText(nameIssue(form.value.name, form.value.type, { atRoot: atRoot.value }));
  }
);
const onSubmit = async () => {
  touched.value = true;
  const issue = nameIssue(form.value.name, form.value.type, { atRoot: atRoot.value });
  if (issue) {
    error.value = issueText(issue);
    return;
  }
  loading.value = true;
  try {
    const data = await $fetch(
      `/api/folder/${route.params.id || "root"}`,
      {
        method: "POST",
        body: form.value,
      }
    );
    if (data.id) {
      open.value = false;
      form.value.name = "";
      if (form.value.type === "folder") {
        router.push(`/${data.id}`);
      } else {
        window.location.reload();
      }
    }
    loading.value = false;
  } catch (errors) {
    if (errors?.data?.message) {
      error.value = errors.data.message;
    } else {
      error.value = t("errors.generic");
    }
    loading.value = false;
  }
};
</script>
<template>
  <UModal
    v-model:open="open"
    :title="form.type === 'folder' ? $t('folder.newFolder') : $t('file.newFile')"
  >
    <template #body>
      <div class="flex flex-col gap-4">
        <UFormField
          :error="error"
          :help="`${folder?.path ? folder.path + '/' : ''}${form.name}`"
        >
          <UInput
            :label="$t('sort.name')"
            v-model="form.name"
            @input="touched = true"
            :placeholder="$t('create.placeholder', { type: form.type === 'folder' ? $t('kinds.folder') : $t('kinds.other') })"
            size="xl"
            class="w-full"
          />
        </UFormField>
        <div class="flex justify-end gap-4 mt-8">
          <UButton :label="$t('common.cancel')" color="neutral" @click="open = false" />
          <UButton
            :label="$t('common.submit')"
            color="primary"
            variant="solid"
            :loading="loading"
            @click="onSubmit"
          />
        </div>
      </div>
    </template>
  </UModal>
  <AppDropdownMenu
    :items="items"
    :content="{ align: 'start' }"
    :ui="{
      content: 'w-48',
    }"
  >
    <UButton
      icon="lucide:plus"
      color="neutral"
      variant="outline"
      :label="$t('common.new')"
      class="h-9 w-full justify-center sm:h-8 sm:w-auto max-sm:h-11"
    />
  </AppDropdownMenu>
</template>
