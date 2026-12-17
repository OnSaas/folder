import { readCredentials } from "../../../telegram/settings";
import { readSettings } from "../../../telegram/state";

export default defineEventHandler(async event => {
  setHeader(event, "Cache-Control", "no-store");
  const { credential } = await readSettings();
  return { token: credential ? (await readCredentials(credential))?.token ?? "" : "" };
});
