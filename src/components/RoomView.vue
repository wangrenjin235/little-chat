<script setup lang="ts">
import { computed, ref } from "vue";
import { Mic, Video } from "lucide-vue-next";
import { useCallStore } from "../stores/call";
import { useRoomStore } from "../stores/room";
import RoomHeader from "./RoomHeader.vue";
import CallDock from "./CallDock.vue";
import MessageList from "./MessageList.vue";
import Composer from "./Composer.vue";
import PeersSidebar from "./PeersSidebar.vue";
import InviteModal from "./InviteModal.vue";
import SettingsModal from "./SettingsModal.vue";
import LightboxModal from "./LightboxModal.vue";

const room = useRoomStore();
const call = useCallStore();

const showInvite = ref(false);
const showSettings = ref(false);
const showMobilePeers = ref(false);
const lightboxSrc = ref("");
const lightboxName = ref("");

const incomingCallText = computed(() => {
  const list = room.incomingCallers;
  if (!list.length) return "";
  const names = list.map((c) => c.nickname).slice(0, 2).join("、");
  return `${names}${list.length > 2 ? " 等" : ""} 正在通话中`;
});

function openLightbox(src: string, name: string) {
  lightboxSrc.value = src;
  lightboxName.value = name;
}
</script>

<template>
  <div
    class="h-[100dvh] flex flex-col overflow-hidden"
    style="padding-top: var(--safe-top)"
  >
    <RoomHeader
      @open-invite="showInvite = true"
      @open-settings="showSettings = true"
      @toggle-peers="showMobilePeers = !showMobilePeers"
    />

    <!-- 常驻来电提醒条 -->
    <div
      v-if="room.incomingCallers.length > 0 && !call.inCall"
      class="px-3.5 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[var(--border)] text-xs sm:text-[13px] shrink-0"
      style="background: linear-gradient(90deg, rgba(34, 197, 94, 0.16), rgba(59, 130, 246, 0.16))"
    >
      <div class="flex items-center gap-2 font-semibold">
        <span class="w-2 h-2 rounded-full bg-emerald-400 lc-pulse" />
        <span>{{ incomingCallText }}</span>
      </div>
      <div class="grid grid-cols-2 sm:flex gap-2 shrink-0">
        <button
          type="button"
          class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold border-none inline-flex items-center justify-center gap-1"
          @click="call.startCall('audio')"
        >
          <Mic class="w-3.5 h-3.5" /> 语音加入
        </button>
        <button
          type="button"
          class="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold border-none inline-flex items-center justify-center gap-1"
          @click="call.startCall('video')"
        >
          <Video class="w-3.5 h-3.5" /> 视频加入
        </button>
      </div>
    </div>

    <CallDock />

    <!-- 主体：聊天流 + 侧边栏 -->
    <div class="flex-1 flex min-h-0 relative">
      <section class="flex-1 flex flex-col min-w-0 bg-[var(--bg)]">
        <MessageList
          @open-invite="showInvite = true"
          @preview-image="openLightbox"
        />
        <Composer />
      </section>

      <PeersSidebar :mobile-open="showMobilePeers" @close="showMobilePeers = false" />
    </div>

    <InviteModal :open="showInvite" @close="showInvite = false" />
    <SettingsModal :open="showSettings" @close="showSettings = false" />
    <LightboxModal :src="lightboxSrc" :name="lightboxName" @close="lightboxSrc = ''" />
  </div>
</template>
