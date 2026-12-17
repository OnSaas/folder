export const useFile = () => {
  const route = useRoute();
  const url = computed(() => `/api/files/file/${route.params.id}`);
  const { data: file, pending: loading, error } = useFetch<IFile>(url, { lazy: true });
  return { file, loading, error };
};
