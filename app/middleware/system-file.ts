export default defineNuxtRouteMiddleware((to) => {
  if (to.path === "/file" || to.path === "/file/") return navigateTo("/", { replace: true });
});
