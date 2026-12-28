<script setup lang="ts">
const { t } = useI18n();
const { fetch: fetchSession } = useUserSession();
const toast = useAppToast();
const colorMode = useColorMode();
const password = ref("");
const error = ref("");
const touched = ref(false);
const loading = ref(false);
const localError = computed(() =>
  touched.value && !password.value ? t("auth.passwordRequired") : ""
);
const isDark = computed(() => colorMode.value === "dark");

const submit = async () => {
  if (loading.value) return;
  touched.value = true;
  error.value = "";
  if (!password.value) return;
  loading.value = true;
  try {
    await $fetch("/api/auth/login", {
      method: "POST",
      body: { password: password.value },
    });
    await fetchSession();
    await navigateTo("/");
    toast.add({ title: t("feedback.signedIn"), color: "success" });
  } catch (failure) {
    error.value = actionErrorMessage(failure, t("errors.invalidPassword"), t("errors.serverBusy"));
    toast.add({ title: error.value, color: "error" });
  } finally {
    loading.value = false;
  }
};
</script>
<template>
  <div class="mx-auto flex w-full max-w-sm flex-col items-center gap-6">
    <img :src="isDark ? '/logo-dark.png' : '/logo.png'" alt="Folder" class="h-10 w-auto" />
    <UCard class="w-full rounded-2xl shadow-none ring-default">
      <form class="flex flex-col gap-4" @submit.prevent="submit">
        <UFormField :label="$t('auth.password')" :error="error || localError || undefined">
          <UInput
            v-model="password"
            type="password"
            icon="lucide:lock"
            @input="touched = true"
            autocomplete="current-password"
            class="w-full"
          />
        </UFormField>
        <UButton
          type="submit"
          color="primary"
          variant="solid"
          :loading="loading"
          block
        >
          {{ $t("auth.signIn") }}
        </UButton>
      </form>
    </UCard>
  </div>
</template>
