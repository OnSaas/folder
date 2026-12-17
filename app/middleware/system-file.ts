export default defineNuxtRouteMiddleware(async (to) => {
  const prefix = "/file/";
  const legacy = !to.path.startsWith(prefix) && to.path !== "/file";
  const path = to.path.slice(legacy ? 1 : prefix.length).replace(/\/$/, "");
  if (!legacy && !path) return navigateTo("/", { replace: true });

  const serial = useState("system-file-request", () => 0);
  const request = ++serial.value;
  const location = useState<{ path: string; file?: IFile; error?: string }>("system-file-location");
  const { $i18n: { t } } = useNuxtApp();
  try {
    const result = await $fetch<{ file?: IFile; redirect?: string }>("/api/files/location", {
      query: { path, ...(legacy ? { legacy: "1" } : {}) },
    });
    if (request !== serial.value) return;
    if (result.redirect && result.redirect !== to.path) {
      return navigateTo({ path: result.redirect, query: to.query, hash: to.hash }, { replace: true });
    }
    location.value = { path: to.path, file: result.file };
  } catch (error) {
    if (request !== serial.value) return;
    location.value = { path: to.path, error: actionErrorMessage(error, t("errors.generic"), t("errors.serverBusy")) };
  }
});
