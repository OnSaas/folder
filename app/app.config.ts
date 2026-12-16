export default defineAppConfig({
  ui: {
    colors: {
      primary: "folder",
      neutral: "sand",
    },
    button: {
      slots: {
        label: "text-sm font-medium",
        leadingIcon: "*:stroke-[1.75px]",
        trailingIcon: "*:stroke-[1.75px]",
      },
      defaultVariants: {
        color: "neutral",
        variant: "ghost",
        size: "md",
      },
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
        itemTrailingIcon: "*:stroke-[1.75px]",
        content: "folder-select-panel",
      },
      defaultVariants: {
        color: "neutral",
        variant: "outline",
        size: "md",
      },
    },
    dropdownMenu: {
      slots: {
        itemLeadingIcon: "*:stroke-[1.75px]",
        itemTrailingIcon: "*:stroke-[1.75px]",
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
