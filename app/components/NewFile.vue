<script setup>
import { systemFileUrl } from "~~/shared/utils/system-file-url";
const { t } = useI18n();
const props = defineProps(["folder"]);
const router = useRouter();
const toast = useAppToast();
const filesTick = useState("files-refresh-tick", () => 0);
const open = ref(false);
const loading = ref(false);
const error = ref("");
const form = ref({
  name: "",
  type: "folder",
});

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
const atRoot = computed(() => !props.folder);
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
  if (loading.value) return;
  touched.value = true;
  const issue = nameIssue(form.value.name, form.value.type, { atRoot: atRoot.value });
  if (issue) {
    error.value = issueText(issue);
    return;
  }
  loading.value = true;
  error.value = "";
  const body = { ...form.value };
  try {
    const data = await $fetch(`/api/folder/${props.folder?.id || "root"}`, { method: "POST", body });
    if (!data?.id) throw new Error();
    open.value = false;
    form.value.name = "";
    touched.value = false;
    toast.add({ title: t(body.type === "folder" ? "feedback.folderCreated" : "feedback.fileCreated"), color: "success" });
    if (body.type === "folder") await router.push(systemFileUrl([props.folder?.path, body.name].filter(Boolean).join("/")));
    else filesTick.value++;
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.generic"), t("errors.serverBusy"));
    toast.add({ title: error.value, color: "error" });
  } finally {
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
          :error="error || undefined"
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
      </div>
    </template>
    <template #footer>
      <UButton :label="$t('common.cancel')" color="neutral" variant="outline" @click="open = false" />
      <UButton
        :label="$t('common.submit')"
        color="primary"
        variant="solid"
        :loading="loading"
        @click="onSubmit"
      />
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
      data-toolbar-control="new"
      icon="lucide:plus"
      color="neutral"
      variant="outline"
      :label="$t('common.new')"
      class="folder-toolbar-control w-full justify-center sm:w-auto"
    />
  </AppDropdownMenu>
</template>
