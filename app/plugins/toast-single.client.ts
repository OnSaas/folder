export default defineNuxtPlugin(() => {
  const toast = useToast();
  watch(
    () => toast.toasts.value.map((item) => item.id).join(","),
    () => {
      const open = toast.toasts.value.filter((item) => item.open !== false);
      if (open.length <= 1) return;
      for (const item of open.slice(0, -1)) toast.remove(item.id);
    }
  );
});
