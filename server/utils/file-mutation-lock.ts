// The primary namespace shares read-modify-write KV indexes across folders.
const pending = new Map<string, Promise<void>>();

export async function withFileMutationLock<T>(bucket: string, operation: () => Promise<T>): Promise<T> {
  const previous = pending.get(bucket);
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  pending.set(bucket, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (pending.get(bucket) === current) pending.delete(bucket);
  }
}
