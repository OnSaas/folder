import { changeTelegram } from "../../../telegram/settings";

export default defineEventHandler(async event => {
  setHeader(event, "Cache-Control", "no-store");
  const origin = event.context._platform?.cloudflare?.url?.origin ?? getRequestURL(event).origin;
  return changeTelegram(await readBody(event), origin);
});
