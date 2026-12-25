<script setup lang="ts">
import { onMounted, ref } from "vue";
import { AlertTriangle } from "lucide-vue-next";
import type { HealthResponse } from "../shared/protocol";
import { apiRequest } from "./services/api";
import { useRoomStore } from "./stores/room";
import { useSettingsStore } from "./stores/settings";
import LobbyView from "./components/LobbyView.vue";
import RoomView from "./components/RoomView.vue";
import ToastHost from "./components/ToastHost.vue";

const settings = useSettingsStore();
const room = useRoomStore();
const dbNotBound = ref(false);

onMounted(async () => {
  settings.applyTheme(settings.theme);
  try {
    const health = await apiRequest<HealthResponse>("health");
    if (!health.dbBound) {
      dbNotBound.value = true;
    }
  } catch {
    // 忽略纯静态离线预览错误
  }
});
</script>

<template>
  <div class="h-full flex flex-col">
    <div
      v-if="dbNotBound"
      role="alert"
      class="flex items-center justify-center gap-2 px-4 py-2.5 text-xs sm:text-sm bg-orange-950/90 text-orange-100 border-b border-orange-500/40 shrink-0"
    >
      <AlertTriangle class="w-4 h-4 text-orange-400 shrink-0" />
      <span>
        <strong>尚未绑定 D1 数据库：</strong>
        请前往 Cloudflare Pages → <b>设置</b> → <b>绑定</b> → 添加 D1（变量名
        <code class="px-1.5 py-0.5 rounded bg-black/40 font-mono">DB</code>）并重试部署。
      </span>
    </div>

    <div class="flex-1 min-h-0">
      <LobbyView v-if="!room.inRoom" />
      <RoomView v-else />
    </div>

    <ToastHost />
  </div>
</template>
