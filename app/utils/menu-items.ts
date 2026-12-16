export type MenuContentConfig = Record<string, unknown> & {
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  alignOffset?: number;
  collisionPadding?: number | Record<string, number>;
  prioritizePosition?: boolean;
  sticky?: "partial" | "always";
};

export type MenuPositionConfig = {
  collisionPadding?: number | Record<string, number>;
  prioritizePosition?: boolean;
  sticky?: "partial" | "always";
};

type MenuItemLike = {
  type?: string;
  checked?: boolean;
  children?: unknown;
  content?: MenuContentConfig;
  [key: string]: unknown;
};

export function normalizeMenuItems<T = unknown>(
  items: T,
  position: MenuPositionConfig = {}
): T {
  if (!Array.isArray(items)) return items;

  const childContent: MenuContentConfig = {
    side: "bottom",
    align: "end",
    sideOffset: 4,
    alignOffset: 0,
    ...position,
  };

  const visit = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(visit);
    if (!entry || typeof entry !== "object") return entry;

    const item = entry as MenuItemLike;
    const next: MenuItemLike = { ...item };

    if (Array.isArray(item.children)) {
      next.children = visit(item.children);
      if (item.content === undefined) {
        next.content = { ...childContent };
      }
    }

    if (typeof item.checked === "boolean" && !item.type) {
      next.type = "checkbox";
    }

    return next;
  };

  return items.map(visit) as T;
}
