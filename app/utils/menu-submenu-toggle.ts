export type ClosestTarget = {
  closest(selector: string): ClosestTarget | null;
};

export const SUBMENU_TRIGGER_SELECTOR =
  'button[aria-haspopup="menu"][data-state="open"]';

export function findOpenSubmenuTrigger<T extends ClosestTarget>(
  target: T | null | undefined
): T | null {
  if (!target) return null;
  const trigger = target.closest(SUBMENU_TRIGGER_SELECTOR);
  if (!trigger) return null;
  return trigger.closest("[data-reka-menu-content]") ? trigger : null;
}

export function getSubmenuCloseKey(
  dir?: string | null
): "ArrowLeft" | "ArrowRight" {
  return dir === "rtl" ? "ArrowRight" : "ArrowLeft";
}

export type ContainedTarget = {
  contains(node: unknown): boolean;
};

export function createHoverGuard<T extends ContainedTarget>() {
  let suppressed: T | null = null;

  const contains = (element: T, target: unknown): boolean =>
    element === target ||
    (typeof target === "object" && target !== null && element.contains(target));

  return {
    get element(): T | null {
      return suppressed;
    },
    suppress(element: T) {
      suppressed = element;
    },
    clear() {
      suppressed = null;
    },
    isSuppressedTarget(target: unknown): boolean {
      return suppressed !== null && contains(suppressed, target);
    },
    shouldSuppressMove(isMouse: boolean, target: unknown): boolean {
      if (!suppressed || !isMouse) return false;
      return contains(suppressed, target);
    },
    clearIfOutside(target: unknown) {
      if (suppressed !== null && !contains(suppressed, target)) {
        suppressed = null;
      }
    },
  };
}
