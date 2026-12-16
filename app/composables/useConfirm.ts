import { createConfirmDialog } from "../utils/confirm-dialog";

const dialogs = new WeakMap<ReturnType<typeof useNuxtApp>, ReturnType<typeof createConfirmDialog>>();

export function useConfirm() {
  const app = useNuxtApp();
  let dialog = dialogs.get(app);
  if (!dialog) {
    dialog = createConfirmDialog();
    dialogs.set(app, dialog);
  }
  return dialog;
}
