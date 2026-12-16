export const useViewMode = () => {
  const cookie = useCookie<string>("folder_view", { default: () => DEFAULT_VIEW_MODE });
  const view = computed<ViewMode>(() => normalizeViewMode(cookie.value));

  watchEffect(() => {
    if (cookie.value !== view.value) cookie.value = view.value;
  });

  return view;
};
