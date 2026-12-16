import { legacySyncLocation } from "~~/shared/utils/sync-routes";

export default defineNuxtRouteMiddleware((to) => {
  const target = legacySyncLocation(to.path, to.hash);
  if (!target || target === to.path) return;
  return navigateTo({ path: target, query: to.query }, { replace: true });
});
