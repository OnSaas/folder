import { handleDav, applyDavCors, davCorsPreflight, isDavPath } from "../utils/webdav";

export default defineEventHandler(async (event) => {
  const path = getRequestURL(event).pathname;
  if (!isDavPath(path)) return;
  // Only /dav and /webdav get CORS; the rest of the app never advertises it.
  // The preflight must return a real response: a bare `return` resolves to
  // undefined, h3 then keeps running the page handlers and their sign-in
  // redirect overwrites the 204, which makes the browser fail the preflight.
  // sendNoContent keeps the headers staged on the event and answers 204.
  if (davCorsPreflight(event)) return sendNoContent(event, 204);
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
