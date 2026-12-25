<script setup lang="ts">
import { useRoomStore } from "../stores/room";

const room = useRoomStore();
</script>

<template>
  <Teleport to="body">
    <div
      class="fixed left-1/2 -translate-x-1/2 z-[140] flex flex-col items-center gap-2 pointer-events-none max-w-[92vw]"
      style="top: calc(16px + var(--safe-top))"
      role="status"
      aria-live="polite"
    >
      <TransitionGroup name="toast">
        <div
          v-for="item in room.toasts"
          :key="item.id"
          class="px-4 py-2 rounded-full text-[13px] font-medium text-slate-50 bg-slate-900/95 border border-slate-500/30 shadow-xl backdrop-blur-md text-center"
        >
          {{ item.text }}
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<style scoped>
.toast-enter-active,
.toast-leave-active {
  transition: all 0.22s ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(-10px) scale(0.96);
}
</style>
