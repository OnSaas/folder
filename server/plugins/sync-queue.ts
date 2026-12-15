import { SYNC_EVENT_DEBOUNCE_MS } from "../sync/engine";
import { handleSyncQueueBatch } from "../sync/dispatch";
import { getSyncQueue, sendSyncMessage } from "../sync/queue";
import { getSyncStore } from "../sync/runtime";
import { onFileEvent } from "../utils/file-events";

export default defineNitroPlugin((nitroApp) => {
  // Nitro's cloudflare_module preset exports a queue() handler that forwards
  // each batch to this hook (see nitropack presets/cloudflare/runtime).
  nitroApp.hooks.hook("cloudflare:queue", async ({ batch }) => {
    await handleSyncQueueBatch(batch as unknown as Parameters<typeof handleSyncQueueBatch>[0]);
  });

  onFileEvent(async () => {
    if (!getSyncStore() || !getSyncQueue()) return;
    await sendSyncMessage({ type: "event", reason: "file-event" }, { delaySeconds: Math.ceil(SYNC_EVENT_DEBOUNCE_MS / 1000) });
  });
});
