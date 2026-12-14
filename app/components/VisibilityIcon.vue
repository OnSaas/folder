<script setup lang="ts">
defineProps<{
  visibility: "public" | "private" | "inherit";
}>();
const visibilityIcons = {
  public: "lucide:globe",
  private: "lucide:lock",
  inherit: "lucide:folder",
};
</script>
<template>
  <UTooltip :text="visibility" arrow placement="top" :delay-duration="0">
    <Icon
      v-if="visibilityIcons[visibility]"
      :name="visibilityIcons[visibility]"
      class="size-4 shrink-0 opacity-70"
    />
  </UTooltip>
</template>
