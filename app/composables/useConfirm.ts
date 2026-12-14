export type ConfirmRequest = {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
};

const pending = () => useState<ConfirmRequest | null>("confirm-request", () => null);

let resolveFn: ((ok: boolean) => void) | null = null;

export function useConfirm() {
  const request = pending();

  const ask = (next: ConfirmRequest) => {
    const previous = resolveFn;
    resolveFn = null;
    previous?.(false);
    request.value = next;
    return new Promise<boolean>((resolve) => {
      resolveFn = resolve;
    });
  };

  const answer = (ok: boolean) => {
    const resolve = resolveFn;
    if (!resolve) return;
    resolveFn = null;
    request.value = null;
    resolve(ok);
  };

  return { pending: request, ask, answer };
}
