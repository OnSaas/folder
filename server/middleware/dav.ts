import { handleDav, applyDavCors, davCorsPreflight, isDavPath } from "../utils/webdav";

export default defineEventHandler(async (event) => {
  const path = getRequestURL(event).pathname;
  if (!isDavPath(path)) return;
  // Only /dav and /webdav get CORS; the rest of the app never advertises it.
  if (davCorsPreflight(event)) return;
  try {
    const result = await handleDav(event);
    applyDavCors(event);
    return result;
  } catch (err) {
    // Error responses (401/403/404/412/5xx) must carry the CORS headers too,
    // otherwise the browser hides the real status from the page.
    applyDavCors(event);
    throw err;
  }
});
