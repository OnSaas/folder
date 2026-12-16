export default defineNuxtPlugin(() => {
  const viewport = window.visualViewport;
  if (!viewport) return;

  const root = document.documentElement;
  const mobile = window.matchMedia("(width < 640px)");
  let frame = 0;

  const update = () => {
    frame = 0;
    root.style.setProperty("--folder-viewport-width", `${viewport.width}px`);
    root.style.setProperty("--folder-viewport-height", `${viewport.height}px`);
    root.style.setProperty("--folder-viewport-left", `${viewport.offsetLeft}px`);
    root.style.setProperty("--folder-viewport-bottom", `${window.innerHeight - viewport.height - viewport.offsetTop}px`);

    const focused = document.activeElement;
    if (mobile.matches && focused instanceof HTMLElement &&
        focused.matches("input, textarea, [contenteditable=true]")) {
      const body = focused.closest(".folder-modal-body");
      if (body instanceof HTMLElement && focused.closest('.folder-modal-sheet[data-state="open"]')) {
        // scrollIntoView targets the sheet instead of its scrolling body,
        // so move the body directly until the field is inside it.
        const field = focused.getBoundingClientRect();
        const clip = body.getBoundingClientRect();
        if (field.bottom > clip.bottom) body.scrollTop += field.bottom - clip.bottom + 8;
        else if (field.top < clip.top) body.scrollTop -= clip.top - field.top + 8;
      }
    }
  };

  function scheduleUpdate() {
    if (!frame) frame = requestAnimationFrame(update);
    // The sheet layout can settle after the viewport event (keyboard
    // animation, emulation jumps); run once more so the focused field
    // is scrolled against the final clip.
    setTimeout(update, 150);
  }

  // Reka dismissable layers do not reliably treat the open dialog as the
  // highest layer in this stack, so Escape never reaches it. Close the
  // topmost dialog ourselves, unless a menu or select panel is open above
  // it and should consume Escape first.
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (document.querySelector("[role=menu][data-state=open], [role=listbox][data-state=open]")) return;
    const dialogs = document.querySelectorAll(".folder-modal-sheet[data-state=open]");
    const top = dialogs[dialogs.length - 1];
    const close = top?.querySelector(".folder-modal-close");
    if (close instanceof HTMLElement) {
      event.preventDefault();
      close.click();
    }
  });

  update();
  viewport.addEventListener("resize", scheduleUpdate);
  viewport.addEventListener("scroll", scheduleUpdate);
  window.addEventListener("resize", scheduleUpdate);
  window.addEventListener("focusin", scheduleUpdate);
});
