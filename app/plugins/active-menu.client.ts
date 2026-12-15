export default defineNuxtPlugin(() => {
  const active = useState<string | null>("active-file-menu", () => null);
  const route = useRoute();
  watch(
    () => route.fullPath,
    () => {
      active.value = null;
    }
  );
});
