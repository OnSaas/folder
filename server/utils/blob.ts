import { MissingSourceObjectError } from "../storage/drivers/r2";
import { getBlobBinding } from "../sync/runtime";
import { tError } from "./i18n";
import { getDriver, MemoryDriver, R2Driver, type ObjectMeta } from "../storage/drivers";

export const moveBlob = async (source: string, target: string) => {
  if (source === target) return;
  try {
    const driver = getDriver();
    if (driver.move) await driver.move(source, target);
    else if (driver.copy) {
      await driver.copy(source, target);
      await driver.delete(source);
    } else throw new Error("Storage cannot move objects");
  } catch (err) {
    if (err instanceof MissingSourceObjectError) throw err;
    failBlob("errors.cantMove");
  }
};

export const copyBlob = async (source: string, target: string) => {
  if (source === target) return;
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

export function sameObjectVersion(current: ObjectMeta, expected: ObjectMeta) {
  return Boolean(expected.etag && current.etag === expected.etag &&
    current.updatedAt === expected.updatedAt && current.size === expected.size &&
    (!expected.version || current.version === expected.version));
}

export async function copyNewBlob(source: string, target: string, expected?: string | ObjectMeta, expectedVersion?: string) {
  const driver = getDriver();
  const body = await driver.get(source);
  if (!body) throw new MissingSourceObjectError(source);
  const changed = typeof expected === "string" ? body.meta.etag !== expected : expected && !sameObjectVersion(body.meta, expected);
  if (changed || (expectedVersion && body.meta.version !== expectedVersion)) {
    await body.body.cancel();
    throw new Error("Source object changed");
  }
  const conditional = driver instanceof MemoryDriver || (driver instanceof R2Driver && getBlobBinding());
  if (!conditional && await driver.head(target)) {
    await body.body.cancel();
    throw new Error("Target object already exists");
  }
  const written = driver instanceof MemoryDriver || driver instanceof R2Driver
    ? await driver.put(target, body.body, body.meta, conditional ? null : undefined)
    : await driver.put(target, body.body, body.meta);
  return { source: body.meta, target: written };
}

export async function removeCopiedSource(expected: ObjectMeta) {
  const driver = getDriver();
  if (driver instanceof MemoryDriver) {
    if (!driver.deleteVersion(expected)) throw new Error("Source object changed before cleanup");
    return;
  }
  const current = await driver.head(expected.path);
  if (!current) return;
  if (!sameObjectVersion(current, expected)) throw new Error("Source object changed before cleanup");
  await driver.delete(expected.path);
}
