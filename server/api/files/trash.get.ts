import { nudgeAutoclean } from "../../autoclean/nudge";

export default defineEventHandler(async (event) => {
  const user = await getVerifiedUser(event);

  //@ts-ignore
  const listing = await getTrashed(event, user.id);
  await nudgeAutoclean(event);
  return listing;
});
