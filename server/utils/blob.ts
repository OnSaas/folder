import { tError } from "./i18n";
import { getDriver } from "../storage/drivers";

export const moveBlob = async (source: string, target: string) => {
  try {
    const driver = getDriver();
    if (driver.move) await driver.move(source, target);
    else if (driver.copy) {
      await driver.copy(source, target);
      await driver.delete(source);
    } else throw new Error("Storage cannot move objects");
  } catch (err) {
    failBlob("errors.cantMove");
  }
};

export const copyBlob = async (source: string, target: string) => {
  try {
    const driver = getDriver();
    if (driver.copy) return driver.copy(source, target);
  } catch (err) {
    failBlob("errors.cantCopy");
  }
};

function failBlob(key: string): never {
  throw createError({
    status: 500,
    message: tError(useEvent(), key),
  });
}
