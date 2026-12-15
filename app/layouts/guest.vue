<template>
  <div class="relative flex min-h-dvh w-full flex-col items-center justify-center bg-default text-default px-4">
    <div class="absolute top-4 right-4">
      <LanguageSwitcher />
    </div>
    <div class="w-full">
      <slot />
    </div>
  </div>
</template>
