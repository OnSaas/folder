import { readonly, shallowRef } from "vue";

export type ConfirmRequest = {
  title: string;
  description: string;
  danger?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
};

export function createConfirmDialog() {
  const pending = shallowRef<ConfirmRequest | null>(null);
  let resolveAnswer: ((ok: boolean) => void) | undefined;

  function ask(request: ConfirmRequest) {
    resolveAnswer?.(false);
    return new Promise<boolean>((resolve) => {
      resolveAnswer = resolve;
      pending.value = request;
    });
  }

  function answer(ok: boolean) {
    const resolve = resolveAnswer;
    resolveAnswer = undefined;
    pending.value = null;
    resolve?.(ok);
  }

  return { pending: readonly(pending), ask, answer };
}
