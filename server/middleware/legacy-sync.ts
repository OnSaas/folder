import { syncRedirectTarget } from "../../shared/utils/sync-routes";

export default defineEventHandler((event) => {
  const url = getRequestURL(event);
  const target = syncRedirectTarget(url.pathname);
  if (!target) return;
  return sendRedirect(event, `${target}${url.search}`, 301);
});
