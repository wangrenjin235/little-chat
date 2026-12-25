<script setup lang="ts">
import { onMounted, onUnmounted } from "vue";
import { Download, X } from "lucide-vue-next";

const props = defineProps<{
  src: string;
  name: string;
}>();
const emit = defineEmits<{ close: [] }>();

function onKeydown(e: KeyboardEvent) {
  if (props.src && e.key === "Escape") emit("close");
}

onMounted(() => window.addEventListener("keydown", onKeydown));
onUnmounted(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <Teleport to="body">
    <div
      v-if="src"
      class="fixed inset-0 z-[100] bg-black/80 backdrop-blur-md flex flex-col items-center justify-center p-4 gap-3"
      @click.self="emit('close')"
    >
      <img
        :src="src"
        :alt="name || '图片预览'"
        class="max-w-[94vw] max-h-[80vh] rounded-xl shadow-2xl object-contain"
      />
      <div class="flex items-center gap-2.5">
        <a
          :href="src"
          :download="name || 'image.png'"
          class="lc-btn-primary h-10 px-4 rounded-xl text-sm inline-flex items-center gap-1.5 no-underline"
        >
          <Download class="w-4 h-4" />
          <span>保存原图</span>
        </a>
        <button
          type="button"
          class="lc-btn-ghost h-10 px-4 rounded-xl text-sm inline-flex items-center gap-1.5"
          @click="emit('close')"
        >
          <X class="w-4 h-4" />
          <span>关闭</span>
        </button>
      </div>
    </div>
  </Teleport>
</template>
