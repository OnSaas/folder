import { telegramView } from "../../../telegram/settings";

export default defineEventHandler(event => {
  setHeader(event, "Cache-Control", "no-store");
  return telegramView();
});
