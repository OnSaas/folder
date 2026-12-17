type Waitable = {
  waitUntil?: (promise: Promise<unknown>) => void;
  context?: { waitUntil?: (promise: Promise<unknown>) => void };
};

// Read-only polling can wake cleanup at most once per short interval per
// isolate. Mutation wakeups and the persisted cleanup clock still apply.
const POLL_INTERVAL_MS = 5_000;
let nextPollAt = 0;

export async function nudgeAutocleanFromPoll(event: Waitable) {
  const now = Date.now();
  if (now < nextPollAt) return;
  nextPollAt = now + POLL_INTERVAL_MS;
  await nudgeAutoclean(event);
}

// Cleanup must never fail the request that happened to wake it.
export async function nudgeAutoclean(event?: Waitable) {
  const task = (async () => {
    try {
      const { runAutoclean } = await import("./run");
      await runAutoclean();
    } catch (error) {
      console.error("Automatic cleanup failed", error instanceof Error ? error.name : "error");
    }
  })();
  // Nitro on Cloudflare puts waitUntil on the event context, not on the event.
  const waitUntil = event?.waitUntil ?? event?.context?.waitUntil;
  if (waitUntil) {
    try {
      waitUntil(task);
      return;
    } catch {
      // The platform refused to keep the task. Finish it before returning.
    }
  }
  await task;
}
