import { OneDriveDriver } from "~~/server/storage/drivers/onedrive";
import { buildProbeDriver } from "~~/server/utils/storages";

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const driver = await buildProbeDriver(body);
  if (driver instanceof OneDriveDriver) {
    setResponseHeader(event, "Cache-Control", "no-store");
    return driver.testWithRefreshToken();
  }
  return driver.test();
});
