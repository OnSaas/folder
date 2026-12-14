import { tError } from "./i18n";
import { bucketRepository } from "../repositories/bucket";
import { ensureOwnerAndBucket } from "./owner";

export const getVerifiedUser = async (event: any) => {
  const { user } = await requireUserSession(event);
  if (!user) {
    throw createError({
      status: 401,
      message: tError(event, "errors.unauthorized"),
    });
  }
  return user;
};

// The primary storage has no externally visible namespace: every verified
// request resolves to the caller's own (default) bucket at this layer.
export const verifyBucket = async (event: any) => {
  const user = await getVerifiedUser(event);
  let bucket = await bucketRepository.getByUser(user.id);
  if (!bucket) {
    bucket = (await ensureOwnerAndBucket()).bucket;
  }
  if (bucket.userId !== user.id) {
    throw createError({
      status: 401,
      message: tError(event, "errors.unauthorized"),
    });
  }
  return { bucket, user };
};
