export const useViewMode = () => {
  const cookie = useCookie<string>("folder_view", { default: () => DEFAULT_VIEW_MODE });
  const view = computed<ViewMode>({
    get: () => normalizeViewMode(cookie.value),
    set: (mode) => { cookie.value = mode; },
  });

  watchEffect(() => {
    if (cookie.value !== view.value) cookie.value = view.value;
  });

  return view;
};
