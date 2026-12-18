<template>
  <div class="flex w-full min-w-0 flex-col gap-2 sm:ml-auto sm:w-auto sm:flex-row sm:flex-wrap sm:items-stretch">
    <div class="flex min-w-0 items-stretch gap-2 max-[359px]:gap-1 sm:contents">
      <slot name="leading" />
      <div class="ml-auto flex items-stretch gap-2 max-[359px]:gap-1 sm:contents">
        <slot name="view" />
      </div>
    </div>
    <slot />
    <div v-if="$slots.create" class="grid grid-cols-2 gap-2 sm:contents">
      <slot name="create" />
    </div>
  </div>
</template>
