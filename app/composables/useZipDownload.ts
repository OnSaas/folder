import { DownloadZip, type ZipSink } from "../utils/download-zip";

type Picker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
type Manifest = { files: { id: string; path: string; size: number }[]; count: number; totalSize: number };

// Only assigned by browser event handlers. All menus share one active transfer.
let controller: AbortController | undefined;
const resumeSave = shallowRef<(() => void) | null>(null);

function archiveName(folder?: string) {
  if (folder) return folder.replace(/[\\/:*?"<>|]/g, "_") + ".zip";
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `download-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.zip`;
}

function blobSink(name: string) {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  return {
    async write(bytes: Uint8Array<ArrayBuffer>) {
      parts.push(bytes);
      length += bytes.length;
    },
    async truncate(size: number) {
      while (length > size) length -= parts.pop()!.length;
    },
    async close() {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob(parts, { type: "application/zip" }));
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    },
    async abort() { parts.length = 0; },
  };
}

export function useZipDownload() {
  const { t } = useI18n();
  const toast = useAppToast();
  const progress = useState("zip-progress", () => "");
  const downloading = computed(() => Boolean(progress.value));

  async function downloadZip(ids: string[], folder?: string) {
    if (controller) return;
    if (ids.length > 1000) return toast.add({ title: t("file.zipLimit"), color: "error" });
    controller = new AbortController();
    const { signal } = controller;
    progress.value = t("file.zipPreparing");
    let sink: (ZipSink & { close(): Promise<void>; abort(): Promise<void> }) | undefined;
    try {
      const { files, count } = await $fetch<Manifest>("/api/files/download-list", {
        method: "POST", body: { ids }, signal,
      });
      if (!count) return toast.add({ title: t("file.zipEmpty"), color: "info" });
      const name = archiveName(folder);
      const browser = window as Window & { showSaveFilePicker?: Picker };
      let zip: DownloadZip | undefined;
      let done = 0;
      for (const [index, file] of files.entries()) {
        signal.throwIfAborted();
        progress.value = t("file.zipProgress", { current: index + 1, count });
        const response = await fetch("/api/files/download/" + encodeURIComponent(file.id), { signal })
          .catch(() => null);
        signal.throwIfAborted();
        if (!response?.ok || !response.body) {
          await response?.body?.cancel().catch(() => {});
          continue;
        }
        if (!zip) {
          if (browser.showSaveFilePicker) {
            // A slow manifest or first request can exhaust transient user activation.
            if (navigator.userActivation && !navigator.userActivation.isActive) {
              await new Promise<void>((resolve) => {
                resumeSave.value = resolve;
                signal.addEventListener("abort", () => resolve(), { once: true });
              });
              resumeSave.value = null;
              signal.throwIfAborted();
            }
            const handle = await browser.showSaveFilePicker({ suggestedName: name });
            sink = await handle.createWritable();
          } else {
            sink = blobSink(name);
          }
          zip = new DownloadZip(sink);
        }
        if (await zip.add(file.path, file.size, response.body)) done++;
      }
      signal.throwIfAborted();
      if (!done || !zip || !sink) return toast.add({ title: t("file.zipFailed", { count }), color: "error" });
      await zip.finish();
      signal.throwIfAborted();
      await sink.close();
      sink = undefined;
      toast.add({
        title: t(done === count ? "file.zipComplete" : "file.zipPartial", { done, failed: count - done }),
        color: done === count ? "success" : "warning",
      });
    } catch (error) {
      if (!signal.aborted && !(error instanceof DOMException && error.name === "AbortError")) {
        toast.add({ title: t("file.zipError"), color: "error" });
      }
    } finally {
      controller.abort();
      await sink?.abort().catch(() => {});
      controller = undefined;
      progress.value = "";
      resumeSave.value = null;
    }
  }

  return { downloading, progress, resumeSave, downloadZip, cancelZip: () => controller?.abort() };
}
