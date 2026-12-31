export default defineAppConfig({
  ui: {
    colors: {
      primary: "folder",
      neutral: "sand",
    },
    button: {
      slots: {
        base: "folder-button rounded-full",
        label: "text-sm font-medium",
        leadingIcon: "*:stroke-[1.75px]",
        trailingIcon: "*:stroke-[1.75px]",
      },
      variants: {
        square: {
          true: "aspect-square justify-center rounded-lg",
        },
      },
      defaultVariants: {
        color: "primary",
        variant: "outline",
        size: "md",
      },
    },
    badge: {
      slots: { base: "min-h-5 rounded-full tabular-nums" },
    },
    tabs: {
      slots: {
        list: "rounded-full",
        indicator: "rounded-full",
        trigger: "rounded-full",
      },
    },
    formField: {
      slots: { root: "folder-form-field" },
    },
    input: {
      slots: {
        leadingIcon: "*:stroke-[1.75px]",
        trailingIcon: "*:stroke-[1.75px]",
      },
      defaultVariants: {
        size: "md",
      },
    },
    select: {
      slots: {
        leadingIcon: "*:stroke-[1.75px]",
        trailingIcon: "*:stroke-[1.75px]",
        itemLeadingIcon: "*:stroke-[1.75px]",
        itemLabel: "truncate flex-1 text-left",
        itemTrailing: "ms-auto inline-flex gap-1.5 items-center empty:hidden",
        itemTrailingIcon: "shrink-0 *:stroke-[1.75px]",
        content: "folder-select-panel w-max min-w-0",
        group: "px-1 py-1.5 isolate",
        separator: "-mx-1 my-1.5 h-px bg-border",
      },
      variants: {
        size: {
          sm: {
            item: "px-2 py-1.5 text-xs gap-1.5",
            itemLeadingIcon: "size-4",
            itemTrailingIcon: "size-4",
          },
          md: {
            item: "px-2 py-2 text-sm gap-2",
            itemLeadingIcon: "size-4",
            itemTrailingIcon: "size-4",
          },
        },
      },
      defaultVariants: {
        color: "neutral",
        variant: "outline",
        size: "md",
      },
    },
    dropdownMenu: {
      slots: {
        content: "w-max min-w-0",
        group: "px-1 py-1.5 isolate",
        separator: "-mx-1 my-1.5 h-px bg-border",
        itemLeadingIcon: "*:stroke-[1.75px]",
        itemLabel: "truncate flex-1 text-left",
        itemTrailing: "ms-auto inline-flex gap-1.5 items-center empty:hidden",
        itemTrailingIcon: "shrink-0 *:stroke-[1.75px]",
      },
      variants: {
        size: {
          sm: {
            item: "px-2 py-1.5 text-xs gap-1.5",
            itemLeadingIcon: "size-4",
            itemTrailingIcon: "size-4",
          },
          md: {
            item: "px-2 py-2 text-sm gap-2",
            itemLeadingIcon: "size-4",
            itemTrailingIcon: "size-4",
          },
        },
      },
    },
    contextMenu: {
      slots: {
        content: "w-max min-w-0",
        group: "px-1 py-1.5 isolate",
        separator: "-mx-1 my-1.5 h-px bg-border",
        itemLeadingIcon: "*:stroke-[1.75px]",
        itemLabel: "truncate flex-1 text-left",
        itemTrailing: "ms-auto inline-flex gap-1.5 items-center empty:hidden",
        itemTrailingIcon: "shrink-0 *:stroke-[1.75px]",
      },
      variants: {
        size: {
          sm: {
            item: "px-2 py-1.5 text-xs gap-1.5",
            itemLeadingIcon: "size-4",
            itemTrailingIcon: "size-4",
          },
          md: {
            item: "px-2 py-2 text-sm gap-2",
            itemLeadingIcon: "size-4",
            itemTrailingIcon: "size-4",
          },
        },
      },
    },
    navigationMenu: {
      slots: {
        linkLeadingIcon: "*:stroke-[1.75px]",
        linkTrailingIcon: "*:stroke-[1.75px]",
      },
    },
    tooltip: {
      slots: {
        content: "bg-(--ui-bg-inverted) text-(--ui-bg) ring-(--ui-border-inverted)",
        arrow: "fill-(--ui-border-inverted)",
      },
    },
    modal: {
      slots: {
        header: "folder-modal-header",
        wrapper: "folder-modal-heading",
        body: "folder-modal-body",
        footer: "folder-modal-footer flex items-center justify-end gap-1.5 p-4 sm:px-6",
        close: "folder-modal-close",
      },
      variants: {
        fullscreen: {
          false: {
            content: "folder-modal-sheet",
            overlay: "folder-modal-backdrop",
          },
        },
      },
    },
  },
});
