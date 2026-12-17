export default defineNuxtPlugin(() => {
  const { session } = useUserSession();
  globalThis.$fetch = $fetch.create({
    async onResponseError({ response }) {
      if (response.status !== 401 || !session.value?.user || useRoute().path === "/auth/signin") return;
      session.value = null;
      await navigateTo("/auth/signin");
    },
  });
});
