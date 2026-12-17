import {
  createHoverGuard,
  findOpenSubmenuTrigger,
  getSubmenuCloseKey,
} from "~/utils/menu-submenu-toggle";

export default defineNuxtPlugin(() => {
  const hoverGuard = createHoverGuard<Element>();

  function handleDocumentClick(event: MouseEvent) {
    if (!(event.target instanceof Element)) return;

    const openTrigger = findOpenSubmenuTrigger<Element>(event.target);
    if (openTrigger) {
      const contentId = openTrigger.getAttribute("aria-controls");
      const content = contentId ? document.getElementById(contentId) : null;
      if (!content) return;

      event.preventDefault();
      event.stopPropagation();

      const dir =
        openTrigger.closest("[dir]")?.getAttribute("dir") ??
        document.documentElement.getAttribute("dir");
      content.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: getSubmenuCloseKey(dir),
          bubbles: true,
          cancelable: true,
        })
      );
      hoverGuard.suppress(openTrigger);
      return;
    }

    if (hoverGuard.isSuppressedTarget(event.target)) {
      hoverGuard.clear();
      return;
    }
    hoverGuard.clearIfOutside(event.target);
  }

  function handleDocumentPointerMove(event: PointerEvent) {
    if (
      hoverGuard.shouldSuppressMove(event.pointerType === "mouse", event.target)
    ) {
      event.stopPropagation();
      return;
    }
    hoverGuard.clearIfOutside(event.target);
  }

  function handleDocumentPointerOut(event: PointerEvent) {
    if (
      hoverGuard.isSuppressedTarget(event.target) &&
      !hoverGuard.isSuppressedTarget(event.relatedTarget)
    ) {
      hoverGuard.clear();
    }
  }

  document.addEventListener("click", handleDocumentClick, true);
  document.addEventListener("pointermove", handleDocumentPointerMove, true);
  document.addEventListener("pointerout", handleDocumentPointerOut, true);
});
