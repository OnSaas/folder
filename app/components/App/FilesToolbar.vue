<template>
  <div
    data-files-toolbar
    class="grid w-full min-w-0 grid-cols-[minmax(0,76fr)_minmax(0,99fr)] items-center gap-2 sm:ml-auto sm:flex sm:w-auto sm:flex-row sm:flex-wrap"
  >
    <div
      v-if="$slots.leading"
      data-toolbar-slot="leading"
      class="col-start-1 flex min-w-0 empty:hidden sm:contents"
    >
      <slot name="leading" />
    </div>
    <div
      v-if="$slots.view"
      data-toolbar-row="controls"
      class="col-start-2 flex min-w-0 items-center gap-2 empty:hidden sm:contents"
    >
      <slot name="view" />
    </div>
    <div
      v-if="$slots.default"
      data-toolbar-row="extra"
      class="col-span-2 flex min-w-0 gap-2 empty:hidden *:flex-1 sm:contents"
    >
      <slot />
    </div>
    <div
      v-if="$slots.create"
      data-toolbar-row="create"
      class="col-span-2 grid grid-cols-[minmax(0,76fr)_minmax(0,99fr)] gap-2 sm:contents"
    >
      <slot name="create" />
    </div>
  </div>
</template>
