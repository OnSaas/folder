<script setup lang="ts">
const { t } = useI18n();
const { fetch: fetchSession } = useUserSession();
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
  } catch (e: any) {
    error.value = e?.data?.message || t("errors.invalidPassword");
  } finally {
    loading.value = false;
  }
};
</script>
<template>
  <div class="mx-auto flex w-full max-w-sm flex-col items-center gap-6">
    <img :src="isDark ? '/logo-dark.png' : '/logo.png'" alt="Folder" class="h-10 w-auto" />
    <UCard class="w-full shadow-none ring-default">
      <form class="flex flex-col gap-4" @submit.prevent="submit">
        <UFormField :label="$t('auth.password')" :error="error || localError">
          <UInput
            v-model="password"
            type="password"
            @input="touched = true"
            :placeholder="$t('auth.passwordPlaceholder')"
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
