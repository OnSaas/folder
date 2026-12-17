import { reactive } from "vue";

export type UploadStatus = "queued" | "uploading" | "done" | "error" | "cancelled";

export type UploadItem = {
  id: string;
  name: string;
  size: number;
  progress: number;
  status: UploadStatus;
  error?: string;
  targetLabel: string;
};

type StartOptions = {
  parentId: string;
  targetPath: string;
  targetLabel: string;
  onDone?: () => void;
};

type Entry = {
  item: UploadItem;
  abort?: () => void;
  cancelled?: boolean;
  file?: File;
  options?: StartOptions;
};

const state = reactive({
  items: [] as UploadItem[],
  open: false,
});

const entries = new Map<string, Entry>();

function newId() {
  return `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

async function imageDimensions(file: File) {
  if (!file.type.startsWith("image/")) return "";
  try {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.src = url;
    const size = await new Promise<string>((resolve) => {
      image.onload = () => resolve(`${image.width}x${image.height}`);
      image.onerror = () => resolve("");
    });
    URL.revokeObjectURL(url);
    return size;
  } catch {
    return "";
  }
}

async function start(item: UploadItem, file: File, options: StartOptions, feedback: { done: (name: string) => void; failed: (error: string) => void; fallback: string; serverFallback: string }) {
  const entry = entries.get(item.id);
  if (!entry) return;
  entry.cancelled = false;
  item.status = "uploading";
  item.error = undefined;
  state.open = true;

  const dimensions = await imageDimensions(file);
  if (entry.cancelled) return;
  const headers: Record<string, string> = {
    "x-amz-meta-content-type": file.type,
  };
  if (dimensions) headers["x-amz-meta-dimensions"] = dimensions;

  const upload = useMultipartUpload(`/upload/${options.parentId}`, {
    partSize: chunkSize(file.size),
    concurrent: 10,
    prefix: options.targetPath,
    fetchOptions: { headers },
  });

  let stopWatching: (() => void) | undefined;
  try {
    const { progress, completed, abort } = upload(file);
    entry.abort = abort;
    stopWatching = watch(progress, (value) => {
      const next = Number(value) || 0;
      if (next > item.progress) item.progress = next;
    });
    await completed;
    if (entry.cancelled) return;
    item.progress = 100;
    item.status = "done";
    feedback.done(item.name);
    options.onDone?.();
  } catch (err) {
    if (entry.cancelled) {
      item.status = "cancelled";
      return;
    }
    item.status = "error";
    item.error = actionErrorMessage(err, feedback.fallback, feedback.serverFallback);
    feedback.failed(item.error);
  } finally {
    stopWatching?.();
    entry.abort = undefined;
  }
}

export const useUploads = () => {
  const { t } = useI18n();
  const toast = useAppToast();
  const feedback = () => ({
    done: (name: string) => toast.add({ title: t("feedback.uploadDone"), description: name, color: "success" }),
    failed: (error: string) => toast.add({ title: error, color: "error" }),
    fallback: t("upload.failedRetry"),
    serverFallback: t("errors.serverBusy"),
  });
  const enqueue = (files: File[], options: StartOptions) => {
    const list = [...files];
    if (!list.length) return;
    for (const file of list) {
      const item = reactive<UploadItem>({
        id: newId(),
        name: file.webkitRelativePath || file.name,
        size: file.size,
        progress: 0,
        status: "queued",
        targetLabel: options.targetLabel,
      });
      state.items.unshift(item);
      entries.set(item.id, { item, file, options });
      void start(item, file, options, feedback());
    }
  };

  const cancel = (id: string) => {
    const entry = entries.get(id);
    if (!entry || entry.item.status !== "uploading") return;
    entry.cancelled = true;
    entry.abort?.();
    entry.item.status = "cancelled";
  };

  const retry = (id: string) => {
    const entry = entries.get(id);
    if (!entry?.file || !entry.options || entry.item.status !== "error") return;
    entry.item.progress = 0;
    void start(entry.item, entry.file, entry.options, feedback());
  };

  const clearFinished = () => {
    state.items = state.items.filter((item) => {
      if (item.status === "done" || item.status === "cancelled") {
        entries.delete(item.id);
        return false;
      }
      return true;
    });
  };

  const remove = (id: string) => {
    entries.delete(id);
    state.items = state.items.filter((item) => item.id !== id);
  };

  return {
    state,
    enqueue,
    cancel,
    retry,
    remove,
    clearFinished,
  };
};
