<template>
  <div
    data-files-toolbar
    class="flex w-full min-w-0 flex-col gap-2 sm:ml-auto sm:w-auto sm:flex-row sm:flex-wrap sm:items-center"
  >
    <div
      v-if="$slots.leading || $slots.view"
      data-toolbar-row="controls"
      class="flex min-w-0 items-center gap-2 max-[359px]:gap-1.5 sm:contents"
    >
      <slot name="leading" />
      <div class="ml-auto flex shrink-0 items-center gap-2 max-[359px]:gap-1.5 sm:contents">
        <slot name="view" />
      </div>
    </div>
    <div
      v-if="$slots.default"
      data-toolbar-row="extra"
      class="flex min-w-0 gap-2 empty:hidden *:flex-1 sm:contents"
    >
      <slot />
    </div>
    <div
      v-if="$slots.create"
      data-toolbar-row="create"
      class="grid grid-cols-2 gap-2 sm:contents"
    >
      <slot name="create" />
    </div>
  </div>
</template>
