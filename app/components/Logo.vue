<script setup lang="ts">
// Folder mark: "folder" icon from mizorewww/aniterial (MIT, Copyright (c) 2026
// mizorewww; Material Symbols outline, Apache-2.0). Full licence text is kept in
// LICENSE-aniterial.txt at the repository root.
// The glyph fills its container edge to edge (no theme-colour padding); the
// container only clips it to rounded corners.
withDefaults(defineProps<{ size?: "md" | "lg" }>(), { size: "md" });
</script>

<template>
  <div
    :class="[
      'shrink-0 overflow-hidden',
      size === 'lg' ? 'h-12 rounded-xl' : 'h-9 rounded-lg',
    ]"
    style="aspect-ratio: 23.2 / 19.4"
    aria-hidden="true"
  >
    <svg
      class="folder-logo block h-full w-full"
      viewBox="0.4 1.9 23.2 19.4"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Folder"
    >
      <g class="body">
        <path
          fill="#F57C00"
          d="M1.75 6a3 3 0 0 1 3-3H8.4q1 0 1.7.7L12 5.6h7.25a3 3 0 0 1 3 3V17a3 3 0 0 1-3 3H4.75a3 3 0 0 1-3-3Z"
        />
        <g class="paper">
          <rect x="3.5" y="7.25" width="17" height="11.5" rx="2" fill="#FFF" />
        </g>
        <g class="flap">
          <path
            fill="#FFC107"
            d="M1.5 12a2.5 2.5 0 0 1 2.5-2.5h16a2.5 2.5 0 0 1 2.5 2.5v6a3 3 0 0 1-3 3h-15a3 3 0 0 1-3-3Z"
          />
        </g>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.folder-logo .body,
.folder-logo .flap,
.folder-logo .paper {
  transform-origin: 12px 21px;
  animation-duration: 0.8s;
  animation-timing-function: ease-in-out;
}
.folder-logo .body {
  animation-name: folder-logo-bounce;
}
.folder-logo .flap {
  animation-name: folder-logo-open;
}
.folder-logo .paper {
  animation-name: folder-logo-peek;
  transform-origin: 12px 13px;
}
.folder-logo:hover .body {
  animation-name: folder-logo-bounce-again;
}
.folder-logo:hover .flap {
  animation-name: folder-logo-open-again;
}
.folder-logo:hover .paper {
  animation-name: folder-logo-peek-again;
}
@keyframes folder-logo-bounce {
  0%,
  58%,
  100% {
    transform: none;
  }
  13% {
    transform: scale(1.035, 0.93);
  }
  33% {
    transform: scale(0.98, 1.04);
  }
  78% {
    transform: scale(1.015, 0.975);
  }
}
@keyframes folder-logo-open {
  0%,
  10%,
  100% {
    transform: none;
  }
  38% {
    transform: scale(1.07, 0.63);
  }
  55% {
    transform: scale(1.055, 0.68);
  }
  80% {
    transform: scale(0.995, 1.05);
  }
}
@keyframes folder-logo-peek {
  0%,
  19%,
  100% {
    transform: none;
  }
  48% {
    transform: translateY(-3.2px) rotate(-5deg);
  }
  75% {
    transform: translateY(0.45px) rotate(1deg);
  }
  89% {
    transform: translateY(-0.14px);
  }
}
@keyframes folder-logo-bounce-again {
  0%,
  58%,
  100% {
    transform: none;
  }
  13% {
    transform: scale(1.035, 0.93);
  }
  33% {
    transform: scale(0.98, 1.04);
  }
  78% {
    transform: scale(1.015, 0.975);
  }
}
@keyframes folder-logo-open-again {
  0%,
  10%,
  100% {
    transform: none;
  }
  38% {
    transform: scale(1.07, 0.63);
  }
  55% {
    transform: scale(1.055, 0.68);
  }
  80% {
    transform: scale(0.995, 1.05);
  }
}
@keyframes folder-logo-peek-again {
  0%,
  19%,
  100% {
    transform: none;
  }
  48% {
    transform: translateY(-3.2px) rotate(-5deg);
  }
  75% {
    transform: translateY(0.45px) rotate(1deg);
  }
  89% {
    transform: translateY(-0.14px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .folder-logo g {
    animation: none !important;
  }
}
</style>
