import { useMediaQuery } from "@vueuse/core";

export function useFileMenuPosition() {
  const desktop = useMediaQuery("(min-width: 640px)");

  return computed(() => ({
    collisionPadding: {
      top: desktop.value ? 8 : 64,
      right: 8,
      bottom: desktop.value ? 8 : 80,
      left: 8,
    },
    // Flip first, then shift on both axes to keep the safe margins even
    // when the trigger itself is inside one of them.
    prioritizePosition: true,
    sticky: "always" as const,
  }));
}
